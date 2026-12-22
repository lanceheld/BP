//! Recent files on the desktop (ADR 0022 §8): the paths the user picked in a native dialog, now or
//! in an earlier session, kept in one small text file in the app's local data folder.
//!
//! The page never sends a path. `add` takes a grant id and copies the grant's path and accepted
//! extensions; `open` turns a stored entry back into a grant, with those extensions, so `fs_write`
//! applies ADR 0013 §2's symlink check to it as to any other grant. `open` applies that check
//! itself too, before granting anything.
//!
//! The file is `bp-recent 1`, then one line per entry, newest first:
//! `<id>\t<openedAt ms>\t<extensions, comma-separated>\t<path percent-encoded>`. A malformed file
//! or line is skipped, never an error; the file is rewritten on the next change.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::atomic::{has_extension, write_atomic_with, NoHooks, WriteOptions};
use crate::error::{FsError, FsErrorCode};
use crate::ipc::{parse_saved_at, MAX_SAVED_AT};
use crate::read::read_limited;
use crate::recovery::create_dir;
use crate::service::{file_name, GrantedFile, Grants};

/// At most this many entries; the oldest drops off. `RECENT_LIMIT` in `@bp/platform`.
pub const RECENT_LIMIT: usize = 10;

const HEADER: &str = "bp-recent 1";
/// The largest store file read or written. Entries that don't fit are dropped, oldest first.
const MAX_STORE_BYTES: u64 = 64 * 1024;
/// A longer path isn't recorded.
const MAX_PATH_BYTES: usize = 4096;
const MAX_ID_LEN: usize = 64;
const MAX_EXTENSIONS: usize = 16;
const MAX_EXTENSION_LEN: usize = 16;

/// One stored entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecentEntry {
    /// `^[0-9a-f-]{1,64}$`, made here; the page refers to the entry by it.
    pub id: String,
    /// Milliseconds since the Unix epoch, when last recorded.
    pub opened_at: u64,
    /// What the granting dialog accepted, for ADR 0013 §2's symlink check. Never empty.
    pub extensions: Vec<String>,
    /// Absolute, valid Unicode, no control characters, at most 4,096 bytes.
    pub path: PathBuf,
}

impl RecentEntry {
    /// The base name, `Landing.bp`.
    pub fn name(&self) -> String {
        file_name(&self.path)
    }

    /// The parent folder's path, for display only.
    pub fn location(&self) -> String {
        self.path
            .parent()
            .map(|parent| parent.to_string_lossy().into_owned())
            .unwrap_or_default()
    }
}

/// The stored list. Every change re-reads the file under the store's lock before writing it, so
/// changes from this process never collide; another app instance's change can be lost if both
/// write at the same moment (the last write wins).
pub struct RecentStore {
    /// `None`: there is no app data folder. The list is empty and changes fail with `io`.
    file: Option<PathBuf>,
    guard: Mutex<()>,
    counter: AtomicU64,
    /// Milliseconds since the Unix epoch; a test sets it.
    now: fn() -> u64,
}

impl RecentStore {
    /// A store in the file `file`, whose folder is created on the first change.
    pub fn new(file: PathBuf) -> Self {
        Self::with_clock(Some(file), now_millis)
    }

    /// A store without a file, for when the system has no folder to give.
    pub fn disabled() -> Self {
        Self::with_clock(None, now_millis)
    }

    fn with_clock(file: Option<PathBuf>, now: fn() -> u64) -> Self {
        Self {
            file,
            guard: Mutex::new(()),
            counter: AtomicU64::new(0),
            now,
        }
    }

    /// The entries, newest first. Never stats or opens the files they name.
    pub fn list(&self) -> Result<Vec<RecentEntry>, FsError> {
        let Some(file) = &self.file else {
            return Ok(Vec::new());
        };
        let _guard = self.lock();
        read_store(file)
    }

    /// Records the file of grant `grant_id`, or moves it to the top keeping its id, and resolves
    /// the new list, whose first entry is that file. A grant that can't be stored (a path that
    /// isn't valid Unicode, is over 4,096 bytes or has a control character, or extensions that
    /// aren't 1 to 16 valid ones) is `unsupported`, and nothing is written, so the caller never
    /// takes another file's entry for this one.
    pub fn add(&self, grants: &Grants, grant_id: u64) -> Result<Vec<RecentEntry>, FsError> {
        let grant = grants
            .get(grant_id)
            .ok_or_else(|| FsError::new(FsErrorCode::NotGranted))?;
        let file = self.file()?;
        let _guard = self.lock();
        let mut entries = read_store(file)?;
        let storable = grant
            .path
            .to_str()
            .filter(|path| is_valid_path(path))
            .is_some()
            && are_valid_extensions(&grant.extensions);
        if !storable {
            return Err(FsError::with_detail(
                FsErrorCode::Unsupported,
                "this file can't be kept in the recent files list",
            ));
        }

        let real = canonical(&grant.path);
        let existing = entries
            .iter()
            .position(|entry| entry.path == grant.path || canonical(&entry.path) == real);
        let id = match existing {
            Some(index) => entries.remove(index).id,
            None => self.new_id(&entries),
        };
        // Newer than every other entry even if the clock went back, so it stays first.
        let newest = entries.first().map_or(0, |entry| entry.opened_at);
        let opened_at = (self.now)().max(newest.saturating_add(1)).min(MAX_SAVED_AT);
        entries.insert(
            0,
            RecentEntry {
                id,
                opened_at,
                extensions: grant.extensions,
                path: grant.path,
            },
        );
        entries.truncate(RECENT_LIMIT);
        write_store(file, entries)
    }

    /// A new grant for the entry `id`, with the extensions stored with it. `not_found` for an
    /// id that isn't stored or malformed, and for a path that is gone or isn't a regular file;
    /// `permission_denied` for a path that is now a link to a file with none of the extensions.
    pub fn open(&self, grants: &Grants, id: &str) -> Result<GrantedFile, FsError> {
        let not_found = || FsError::with_detail(FsErrorCode::NotFound, "no such recent file");
        if !is_valid_id(id) {
            return Err(not_found());
        }
        let Some(file) = &self.file else {
            return Err(not_found());
        };
        let entry = {
            let _guard = self.lock();
            read_store(file)?
                .into_iter()
                .find(|entry| entry.id == id)
                .ok_or_else(not_found)?
        };
        check_openable(&entry)?;
        let name = entry.name();
        let grant_id = grants.insert(entry.path.clone(), entry.extensions);
        Ok(GrantedFile {
            id: grant_id,
            name,
            path: entry.path,
        })
    }

    /// Removes the entry `id`, if stored. `not_found` for a malformed id.
    pub fn remove(&self, id: &str) -> Result<Vec<RecentEntry>, FsError> {
        if !is_valid_id(id) {
            return Err(FsError::with_detail(
                FsErrorCode::NotFound,
                "no such recent file",
            ));
        }
        let file = self.file()?;
        let _guard = self.lock();
        let mut entries = read_store(file)?;
        let before = entries.len();
        entries.retain(|entry| entry.id != id);
        if entries.len() == before {
            return Ok(entries);
        }
        write_store(file, entries)
    }

    /// Empties the list.
    pub fn clear(&self) -> Result<(), FsError> {
        let file = self.file()?;
        let _guard = self.lock();
        write_store(file, Vec::new()).map(drop)
    }

    fn file(&self) -> Result<&Path, FsError> {
        self.file
            .as_deref()
            .ok_or_else(|| FsError::with_detail(FsErrorCode::Io, "there is no app data folder"))
    }

    /// Every update of the file is complete in itself, so a panic leaves nothing to repair.
    fn lock(&self) -> MutexGuard<'_, ()> {
        self.guard.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// `<pid>-<nanoseconds>-<counter>` in hex, as recovery copies' ids (ADR 0021 9b.1): at most
    /// 58 characters.
    fn new_id(&self, taken: &[RecentEntry]) -> String {
        loop {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_or(0, |age| age.as_nanos());
            let id = format!(
                "{:x}-{nanos:x}-{:x}",
                std::process::id(),
                self.counter.fetch_add(1, Ordering::Relaxed)
            );
            if !taken.iter().any(|entry| entry.id == id) {
                return id;
            }
        }
    }
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |age| {
            u64::try_from(age.as_millis()).unwrap_or(MAX_SAVED_AT)
        })
        .min(MAX_SAVED_AT)
}

/// The path with links resolved, or as given if that fails (the file may be gone).
fn canonical(path: &Path) -> PathBuf {
    fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

/// What `open` checks before granting: a regular file now, and ADR 0013 §2's symlink rule.
fn check_openable(entry: &RecentEntry) -> Result<(), FsError> {
    let meta = fs::metadata(&entry.path)?;
    if !meta.is_file() {
        return Err(FsError::with_detail(
            FsErrorCode::NotFound,
            "the recent file is not a regular file",
        ));
    }
    if fs::symlink_metadata(&entry.path)?.file_type().is_symlink()
        && !has_extension(&fs::canonicalize(&entry.path)?, &entry.extensions)
    {
        return Err(FsError::with_detail(
            FsErrorCode::PermissionDenied,
            "the recent file is now a link to a file of another type",
        ));
    }
    Ok(())
}

/// The stored entries, newest first. No file, a file over the limit, a link or a malformed file
/// is an empty list; other read errors are errors.
fn read_store(file: &Path) -> Result<Vec<RecentEntry>, FsError> {
    match fs::symlink_metadata(file) {
        Ok(meta) if meta.is_file() => {}
        Ok(_) => return Ok(Vec::new()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error.into()),
    }
    match read_limited(file, MAX_STORE_BYTES) {
        Ok(bytes) => Ok(parse_store(&bytes)),
        Err(error) if matches!(error.code, FsErrorCode::TooLarge | FsErrorCode::NotFound) => {
            Ok(Vec::new())
        }
        Err(error) => Err(error),
    }
}

/// Writes `entries` (newest first), dropping the oldest ones that don't fit in the limit, and
/// returns what was written.
fn write_store(file: &Path, mut entries: Vec<RecentEntry>) -> Result<Vec<RecentEntry>, FsError> {
    let mut text = format!("{HEADER}\n");
    let mut kept = 0;
    for entry in &entries {
        let line = format_line(entry);
        if (text.len() + line.len()) as u64 > MAX_STORE_BYTES {
            break;
        }
        text.push_str(&line);
        kept += 1;
    }
    entries.truncate(kept);
    if let Some(dir) = file.parent() {
        create_dir(dir)?;
    }
    // `write_atomic` writes through links; the store file may not be one.
    match fs::symlink_metadata(file) {
        Ok(meta) if !meta.is_file() => {
            return Err(FsError::with_detail(
                FsErrorCode::Io,
                format!("not a regular file: {}", file.display()),
            ))
        }
        Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error.into()),
        _ => {}
    }
    let options = WriteOptions {
        max_bytes: MAX_STORE_BYTES,
        hooks: &NoHooks,
        accept: &[],
    };
    write_atomic_with(file, text.as_bytes(), &options)?;
    Ok(entries)
}

fn format_line(entry: &RecentEntry) -> String {
    // Only valid entries are ever made, so the path is valid Unicode.
    let path = entry.path.to_str().unwrap_or_default();
    format!(
        "{}\t{}\t{}\t{}\n",
        entry.id,
        entry.opened_at,
        entry.extensions.join(","),
        encode_path(path)
    )
}

/// Parses a whole store file: the header line, then entries. Lines that don't parse are skipped,
/// as are later duplicates of an id or a path. Sorted newest first (stable, so the file's order
/// breaks ties), at most `RECENT_LIMIT`.
fn parse_store(bytes: &[u8]) -> Vec<RecentEntry> {
    let Some(body) = bytes.strip_prefix(HEADER.as_bytes()) else {
        return Vec::new();
    };
    let Some(body) = body.strip_prefix(b"\n") else {
        return Vec::new();
    };
    let mut entries: Vec<RecentEntry> = Vec::new();
    // A last line without its newline was cut short: it is skipped with the empty piece after it.
    let mut lines: Vec<&[u8]> = body.split(|&b| b == b'\n').collect();
    lines.pop();
    for line in lines {
        let Some(entry) = std::str::from_utf8(line).ok().and_then(parse_line) else {
            continue;
        };
        let duplicate = entries
            .iter()
            .any(|other| other.id == entry.id || other.path == entry.path);
        if !duplicate {
            entries.push(entry);
        }
    }
    entries.sort_by_key(|entry| std::cmp::Reverse(entry.opened_at));
    entries.truncate(RECENT_LIMIT);
    entries
}

/// One entry line, without its newline.
fn parse_line(line: &str) -> Option<RecentEntry> {
    let mut fields = line.split('\t');
    let (id, opened_at, extensions, path) = (
        fields.next()?,
        fields.next()?,
        fields.next()?,
        fields.next()?,
    );
    if fields.next().is_some() || !is_valid_id(id) {
        return None;
    }
    let opened_at = parse_saved_at(opened_at.as_bytes())?;
    let extensions: Vec<String> = extensions.split(',').map(str::to_owned).collect();
    if !are_valid_extensions(&extensions) {
        return None;
    }
    Some(RecentEntry {
        id: id.to_owned(),
        opened_at,
        extensions,
        path: decode_path(path)?,
    })
}

/// `^[0-9a-f-]{1,64}$`: what `new_id` makes, and a subset of the page's `RECENT_ID_PATTERN`.
fn is_valid_id(id: &str) -> bool {
    (1..=MAX_ID_LEN).contains(&id.len())
        && id
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f' | b'-'))
}

/// 1 to 16 extensions of 1 to 16 ASCII letters and digits each.
fn are_valid_extensions(extensions: &[String]) -> bool {
    (1..=MAX_EXTENSIONS).contains(&extensions.len())
        && extensions.iter().all(|extension| {
            (1..=MAX_EXTENSION_LEN).contains(&extension.len())
                && extension.bytes().all(|b| b.is_ascii_alphanumeric())
        })
}

/// Absolute, with a file name, at most 4,096 bytes, and no control character (NUL included).
fn is_valid_path(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= MAX_PATH_BYTES
        && !path.chars().any(char::is_control)
        && Path::new(path).is_absolute()
        && Path::new(path).file_name().is_some()
}

/// Escapes `%` and every control character (tab, CR and LF among them) as `%XX` per UTF-8 byte.
fn encode_path(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    for c in path.chars() {
        if c == '%' || c.is_control() {
            let mut buffer = [0; 4];
            for byte in c.encode_utf8(&mut buffer).bytes() {
                out.push_str(&format!("%{byte:02X}"));
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// The path a field stands for. `None` for a malformed escape (`%` without two hex digits), a raw
/// control byte, bytes that aren't UTF-8 once decoded, and a decoded path `is_valid_path`
/// refuses: a decoded NUL or other control character never reaches the file system.
fn decode_path(field: &str) -> Option<PathBuf> {
    let mut bytes = Vec::with_capacity(field.len());
    let mut rest = field.bytes();
    while let Some(byte) = rest.next() {
        match byte {
            b'%' => {
                let high = hex_digit(rest.next()?)?;
                let low = hex_digit(rest.next()?)?;
                bytes.push(high << 4 | low);
            }
            0x00..=0x1f | 0x7f => return None,
            _ => bytes.push(byte),
        }
    }
    let path = String::from_utf8(bytes).ok()?;
    is_valid_path(&path).then(|| PathBuf::from(path))
}

fn hex_digit(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    const ROOT: &str = "/";
    #[cfg(windows)]
    const ROOT: &str = "C:\\";

    fn abs(rest: &str) -> String {
        format!("{ROOT}{rest}")
    }

    fn entry(id: &str, opened_at: u64, path: &str) -> RecentEntry {
        RecentEntry {
            id: id.to_owned(),
            opened_at,
            extensions: vec!["bp".to_owned()],
            path: PathBuf::from(path),
        }
    }

    fn store_text(lines: &[&str]) -> Vec<u8> {
        let mut text = format!("{HEADER}\n");
        for line in lines {
            text.push_str(line);
            text.push('\n');
        }
        text.into_bytes()
    }

    #[test]
    fn a_line_round_trips() {
        let original = RecentEntry {
            id: "1a-2b-3".to_owned(),
            opened_at: 1_766_400_000_000,
            extensions: vec!["bp".to_owned(), "BPX".to_owned()],
            path: PathBuf::from(abs("Users/me/50% off/Café ☕.bp")),
        };
        let line = format_line(&original);
        assert!(line.contains("50%25 off"), "{line}");
        assert_eq!(parse_line(line.strip_suffix('\n').unwrap()), Some(original));
    }

    #[test]
    fn line_table() {
        let path = abs("d/A.bp");
        let good = format!("ab-1\t5\tbp\t{path}");
        assert_eq!(parse_line(&good), Some(entry("ab-1", 5, &path)));
        let max_id = "a".repeat(64);
        for bad in [
            String::new(),
            "ab-1\t5\tbp".to_owned(),                      // three fields
            format!("ab-1\t5\tbp\t{path}\textra"),         // five
            format!("\t5\tbp\t{path}"),                    // no id
            format!("AB-1\t5\tbp\t{path}"),                // upper case
            format!("a_b\t5\tbp\t{path}"),                 // underscore
            format!("{max_id}a\t5\tbp\t{path}"),           // 65 characters
            format!("ab-1\t\tbp\t{path}"),                 // no time
            format!("ab-1\t-5\tbp\t{path}"),               // sign
            format!("ab-1\t5.0\tbp\t{path}"),              // fraction
            format!("ab-1\t8640000000000001\tbp\t{path}"), // past a JS Date
            format!("ab-1\t5\t\t{path}"),                  // no extension
            format!("ab-1\t5\tbp,\t{path}"),               // an empty one
            format!("ab-1\t5\t.bp\t{path}"),               // a dot
            format!("ab-1\t5\tb p\t{path}"),               // a space
            format!("ab-1\t5\t{}\t{path}", "a".repeat(17)),
            format!("ab-1\t5\t{}\t{path}", vec!["bp"; 17].join(",")),
            "ab-1\t5\tbp\t".to_owned(), // no path
            "ab-1\t5\tbp\trelative/A.bp".to_owned(),
        ] {
            assert_eq!(parse_line(&bad), None, "{bad:?}");
        }
        assert!(parse_line(&format!("{max_id}\t5\tbp\t{path}")).is_some());
    }

    #[test]
    fn malformed_escapes_and_control_characters_are_refused() {
        let ok = abs("d/a%25b.bp");
        assert_eq!(decode_path(&ok), Some(PathBuf::from(abs("d/a%b.bp"))));
        assert_eq!(
            decode_path(&abs("d/caf%C3%A9.bp")),
            Some(PathBuf::from(abs("d/café.bp")))
        );
        for bad in [
            "d/a%.bp",
            "d/a%2.bp",
            "d/a%2",
            "d/a%",
            "d/a%zz.bp",
            "d/a%+1.bp",
            "d/a%-1.bp",
            "d/a% 1.bp",
            "d/a%ff.bp",       // not UTF-8
            "d/a%C3.bp",       // a cut sequence
            "d/a%ED%A0%80.bp", // a surrogate
            "d/a%00.bp",       // NUL
            "d/a%00",
            "d/a%0A.bp",
            "d/a%0D.bp",
            "d/a%09.bp",
            "d/a%1F.bp",
            "d/a%7F.bp",
            "d/a%C2%85.bp", // NEL, a C1 control
            "d/a%C2%9F.bp",
            "d/a\u{85}.bp", // raw C1
            "d/a\u{7f}.bp", // raw DEL
            "d/a\u{1}.bp",  // raw C0
        ] {
            assert_eq!(decode_path(&abs(bad)), None, "{bad:?}");
        }
        assert_eq!(decode_path("%2Fetc%2Fpasswd%00.bp"), None);
        // Longest path.
        let longest = abs(&"a".repeat(MAX_PATH_BYTES - ROOT.len()));
        assert!(decode_path(&longest).is_some());
        assert_eq!(decode_path(&format!("{longest}a")), None);
        // Over the limit once decoded, not before.
        let escaped = abs(&format!(
            "{}%61",
            "a".repeat(MAX_PATH_BYTES - ROOT.len() - 1)
        ));
        assert!(decode_path(&escaped).is_some());
        let over = abs(&format!("{}%61", "a".repeat(MAX_PATH_BYTES - ROOT.len())));
        assert_eq!(decode_path(&over), None);
    }

    #[test]
    fn encoding_escapes_percent_and_controls_only() {
        assert_eq!(encode_path("/a b/%/é"), "/a b/%25/é");
        assert_eq!(encode_path("a\tb\r\nc\0\u{85}"), "a%09b%0D%0Ac%00%C2%85");
    }

    #[test]
    fn store_table() {
        let a = abs("d/A.bp");
        let b = abs("d/B.bp");
        let line_a = format!("aa\t5\tbp\t{a}");
        let line_b = format!("bb\t9\tbp\t{b}");
        // Sorted newest first.
        assert_eq!(
            parse_store(&store_text(&[&line_a, &line_b])),
            vec![entry("bb", 9, &b), entry("aa", 5, &a)]
        );
        // A bad line is skipped; the others stay.
        assert_eq!(
            parse_store(&store_text(&[&line_a, "garbage", "", &line_b])),
            vec![entry("bb", 9, &b), entry("aa", 5, &a)]
        );
        // Later duplicates of an id or a path are dropped.
        let same_id = format!("aa\t7\tbp\t{b}");
        let same_path = format!("cc\t7\tbp\t{a}");
        assert_eq!(
            parse_store(&store_text(&[&line_a, &same_id, &same_path])),
            vec![entry("aa", 5, &a)]
        );
        // A cut last line is skipped.
        let mut cut = store_text(&[&line_a]);
        cut.extend_from_slice(line_b.as_bytes());
        assert_eq!(parse_store(&cut), vec![entry("aa", 5, &a)]);
        // A line that isn't UTF-8 is skipped.
        let mut bad_utf8 = store_text(&[&line_a]);
        bad_utf8.extend_from_slice(b"bb\t9\tbp\t/\xff.bp\n");
        assert_eq!(parse_store(&bad_utf8), vec![entry("aa", 5, &a)]);
        // A wrong or missing header is an empty list.
        for bad in [
            Vec::new(),
            b"bp-recent 1".to_vec(),
            format!("bp-recent 2\n{line_a}\n").into_bytes(),
            format!("bp-recent 1\r\n{line_a}\n").into_bytes(),
            format!("{line_a}\n").into_bytes(),
        ] {
            assert_eq!(parse_store(&bad), vec![], "{bad:?}");
        }
        // At most ten.
        let many: Vec<String> = (0..15)
            .map(|n| format!("{n:x}\t{n}\tbp\t{}", abs(&format!("d/{n}.bp"))))
            .collect();
        let many: Vec<&str> = many.iter().map(String::as_str).collect();
        let parsed = parse_store(&store_text(&many));
        assert_eq!(parsed.len(), RECENT_LIMIT);
        assert_eq!(parsed[0].opened_at, 14);
        assert_eq!(parsed[9].opened_at, 5);
    }

    /// xorshift64*: deterministic, so a failure can be replayed from its seed.
    struct Rng(u64);

    impl Rng {
        fn next(&mut self) -> u64 {
            self.0 ^= self.0 >> 12;
            self.0 ^= self.0 << 25;
            self.0 ^= self.0 >> 27;
            self.0.wrapping_mul(0x2545_f491_4f6c_dd1d)
        }

        fn below(&mut self, n: usize) -> usize {
            (self.next() % n as u64) as usize
        }

        fn pick<'a, T>(&mut self, items: &'a [T]) -> &'a T {
            &items[self.below(items.len())]
        }
    }

    /// What every parsed entry must be, whatever the input.
    fn assert_valid(entry: &RecentEntry, input: &[u8]) {
        let path = entry.path.to_str().expect("a parsed path is Unicode");
        assert!(is_valid_path(path), "{path:?} from {input:?}");
        assert!(!path.contains('\0'), "NUL from {input:?}");
        assert!(is_valid_id(&entry.id), "{:?} from {input:?}", entry.id);
        assert!(are_valid_extensions(&entry.extensions), "{input:?}");
        assert!(entry.opened_at <= MAX_SAVED_AT, "{input:?}");
    }

    /// Characters that make the parser work: separators, escapes, controls, hex digits and
    /// multi-byte UTF-8.
    const ALPHABET: &[&str] = &[
        "a",
        "f",
        "F",
        "0",
        "9",
        "-",
        "_",
        ",",
        ".",
        " ",
        "/",
        "\\",
        ":",
        "%",
        "%0",
        "%00",
        "%2",
        "%25",
        "%C3",
        "%A9",
        "%ff",
        "%0A",
        "%09",
        "%C2%85",
        "\t",
        "\n",
        "\r",
        "\0",
        "\u{7f}",
        "\u{85}",
        "\u{202e}",
        "é",
        "☕",
        "bp",
        "bp-recent 1",
        "\u{10ffff}",
    ];

    #[test]
    fn random_lines_never_yield_an_invalid_entry() {
        let mut rng = Rng(0x9e37_79b9_7f4a_7c15);
        for _ in 0..20_000 {
            let mut line = String::new();
            for _ in 0..rng.below(40) {
                line.push_str(rng.pick(ALPHABET));
            }
            if let Some(entry) = parse_line(&line) {
                assert_valid(&entry, line.as_bytes());
            }
            if let Some(path) = decode_path(&line) {
                assert!(is_valid_path(path.to_str().unwrap()), "{line:?}");
            }
        }
    }

    #[test]
    fn damaged_store_files_never_yield_an_invalid_entry() {
        let lines: Vec<String> = (0..10)
            .map(|n| {
                format!(
                    "{n:x}-a\t{n}\tbp,bpx\t{}",
                    encode_path(&abs(&format!("d/50% é/{n}.bp")))
                )
            })
            .collect();
        let lines: Vec<&str> = lines.iter().map(String::as_str).collect();
        let original = store_text(&lines);
        assert_eq!(parse_store(&original).len(), 10);
        let mut rng = Rng(0x2545_f491_4f6c_dd1d);
        for _ in 0..5_000 {
            let mut bytes = original.clone();
            for _ in 0..1 + rng.below(8) {
                let at = rng.below(bytes.len());
                match rng.below(3) {
                    0 => bytes[at] = rng.next() as u8,
                    1 => bytes.insert(at, *rng.pick(b"%\t\n\r\0\x7f\xc2\x85/0aZ")),
                    _ => {
                        bytes.remove(at);
                    }
                }
            }
            let parsed = parse_store(&bytes);
            assert!(parsed.len() <= RECENT_LIMIT);
            for entry in &parsed {
                assert_valid(entry, &bytes);
            }
        }
    }

    #[test]
    fn any_storable_path_round_trips() {
        let pieces = [
            "a",
            "Z",
            "0",
            " ",
            "%",
            "%25",
            "-",
            ".",
            "é",
            "☕",
            "\u{202e}",
            "\u{10ffff}",
            "/",
            "#",
            "?",
            "&",
        ];
        let mut rng = Rng(42);
        for _ in 0..5_000 {
            let mut path = abs("");
            for _ in 0..1 + rng.below(30) {
                path.push_str(rng.pick(&pieces));
            }
            path.push_str("x.bp");
            assert!(is_valid_path(&path), "{path:?}");
            let encoded = encode_path(&path);
            assert!(
                !encoded.chars().any(char::is_control),
                "{encoded:?} has a control character"
            );
            assert_eq!(decode_path(&encoded), Some(PathBuf::from(&path)));
        }
    }

    #[test]
    fn entries_that_do_not_fit_are_dropped_oldest_first() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("recent.txt");
        // Each path is about 12 KiB once its `%` are escaped: five fit in 64 KiB.
        let entries: Vec<RecentEntry> = (0..RECENT_LIMIT)
            .map(|n| {
                let name = format!("{n}{}.bp", "%".repeat(4000));
                entry(&format!("{n:x}"), 100 - n as u64, &abs(&name))
            })
            .collect();

        let kept = write_store(&file, entries.clone()).unwrap();

        assert_eq!(kept, entries[..5]);
        assert!(fs::metadata(&file).unwrap().len() <= MAX_STORE_BYTES);
        assert_eq!(read_store(&file).unwrap(), kept);
    }

    #[test]
    fn a_recorded_file_comes_first_even_if_the_clock_went_back() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("app");
        fs::create_dir(&dir).unwrap();
        let store = RecentStore::with_clock(Some(dir.join("recent.txt")), || 1_000);
        let grants = Grants::new();
        let newer = dir.join("Newer.bp");
        write_store(
            &dir.join("recent.txt"),
            vec![entry("aa", 5_000, newer.to_str().unwrap())],
        )
        .unwrap();
        let older = grants.insert(dir.join("Older.bp"), vec!["bp".to_owned()]);

        let list = store.add(&grants, older).unwrap();

        assert_eq!(list[0].path, dir.join("Older.bp"));
        assert_eq!(list[0].opened_at, 5_001);
        assert_eq!(list[1].id, "aa");
    }

    #[test]
    fn ids_are_valid_and_unique() {
        let store = RecentStore::disabled();
        let first = store.new_id(&[]);
        let second = store.new_id(&[]);
        assert!(is_valid_id(&first), "{first}");
        assert!(first.len() <= 58);
        assert_ne!(first, second);
    }
}
