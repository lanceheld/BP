//! Recovery copies of unsaved work (ADR 0021 9b): one plain `.bp` file per window in one folder,
//! owned through an OS file lock.
//!
//! A copy is `<id>.bp`, `<id>.meta` (a hint: `savedAt` and the name) and `<id>.lock`. It is owned
//! while `<id>.lock` is locked; the OS releases the lock when the process ends, however it ends.
//! The page never names a path or an id: every call acts on the calling window's own slots.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs::{self, File, Metadata, OpenOptions, TryLockError};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::atomic::{write_atomic_with, NoHooks, WriteOptions, MAX_FILE_BYTES};
use crate::error::{FsError, FsErrorCode};
use crate::ipc::{is_valid_recovery_name, parse_saved_at, RecoveryWrite};
use crate::read::read_limited;

const META_HEADER: &str = "bp-recovery 1";
const MAX_META_BYTES: u64 = 4096;
const MAX_ID_LEN: usize = 64;
/// A temp file of `write_atomic` this old was left by a crash in the middle of a write.
const STALE_TEMP: Duration = Duration::from_secs(60 * 60);
/// Attempts at making a new locked `.lock` file before giving up.
const CREATE_ATTEMPTS: u32 = 16;

/// What `claim` says about a copy; the bytes come with `claimed_read`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecoveryClaim {
    /// The document's file name when written; `None` if never saved or unknown.
    pub name: Option<String>,
    /// Milliseconds since the Unix epoch.
    pub saved_at: u64,
    pub byte_length: u64,
}

/// What happens to a claimed copy.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SettleAction {
    /// It becomes the window's own copy.
    Adopt,
    /// It is left for a later claim.
    Release,
    /// It is deleted.
    Remove,
}

type RemoveFile = fn(&Path) -> io::Result<()>;

/// The ids this process holds a lock on.
type Held = Arc<Mutex<HashSet<String>>>;

/// A copy this window owns: its id and the open, locked `.lock` file.
struct Slot {
    id: String,
    file: File,
    held: Held,
}

impl Drop for Slot {
    fn drop(&mut self) {
        // Explicit, because closing alone may release late (Windows, or a forked child).
        let _ = self.file.unlock();
        lock(&self.held).remove(&self.id);
    }
}

#[derive(Default)]
struct WindowSlots {
    own: Option<Slot>,
    claimed: Option<Slot>,
}

/// Every update of the guarded values is complete in itself, so a panic leaves them usable.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The recovery folder and what each window holds in it.
pub struct RecoveryStore {
    /// `None`: there is no folder, and every call fails with `io`.
    dir: Option<PathBuf>,
    max_bytes: u64,
    held: Held,
    /// `fs::remove_file`; a test makes it fail.
    remove_file: RemoveFile,
    /// Locked only to look up a window. Its own lock is held during its I/O, so one window's
    /// write never blocks another's.
    windows: Mutex<HashMap<String, Arc<Mutex<WindowSlots>>>>,
    counter: AtomicU64,
}

impl RecoveryStore {
    /// A store in `dir`, which is created on first write.
    pub fn new(dir: PathBuf) -> Self {
        Self::with_limit(Some(dir), MAX_FILE_BYTES)
    }

    /// A store without a folder, for when the system has none to give.
    pub fn disabled() -> Self {
        Self::with_limit(None, MAX_FILE_BYTES)
    }

    fn with_limit(dir: Option<PathBuf>, max_bytes: u64) -> Self {
        Self {
            dir,
            max_bytes,
            held: Held::default(),
            remove_file: |path| fs::remove_file(path),
            windows: Mutex::default(),
            counter: AtomicU64::new(0),
        }
    }

    /// Reserves the newest copy that nothing owns for `window`, releasing any claim it has not
    /// settled. Also tidies the folder.
    pub fn claim(&self, window: &str) -> Result<Option<RecoveryClaim>, FsError> {
        let slots = self.window(window);
        let mut slots = lock(&slots);
        slots.claimed = None;
        let dir = self.dir()?;
        let Some(listing) = list(dir)? else {
            return Ok(None);
        };
        for id in listing.others.difference(&listing.copies) {
            // Tidying up must never cost the user a copy that can be offered.
            log_cleanup_failure(self.sweep(dir, id));
        }

        let mut candidates: Vec<(u64, &String)> = listing
            .regular_copies
            .iter()
            .filter_map(|id| {
                let meta = regular(&path_of(dir, id, "bp"))?;
                Some((read_hint(dir, id, &meta).1, id))
            })
            .collect();
        candidates.sort_by(|a, b| b.cmp(a));

        for (_, id) in candidates {
            let Some(slot) = self.lock_existing(dir, id)? else {
                continue;
            };
            // Looked at again now that nobody else can change it.
            let meta = match fs::symlink_metadata(path_of(dir, id, "bp")) {
                Ok(meta) if meta.is_file() => meta,
                Ok(_) => continue,
                Err(error) if error.kind() == io::ErrorKind::NotFound => {
                    log_cleanup_failure(self.remove_copy(dir, slot));
                    continue;
                }
                Err(error) => return Err(error.into()),
            };
            if meta.len() > self.max_bytes {
                log_cleanup_failure(self.remove_copy(dir, slot));
                continue;
            }
            let (name, saved_at) = read_hint(dir, id, &meta);
            slots.claimed = Some(slot);
            return Ok(Some(RecoveryClaim {
                name,
                saved_at,
                byte_length: meta.len(),
            }));
        }
        Ok(None)
    }

    /// The bytes of the copy `window` has claimed.
    pub fn claimed_read(&self, window: &str) -> Result<Vec<u8>, FsError> {
        let slots = self.window(window);
        let slots = lock(&slots);
        let dir = self.dir()?;
        let slot = slots.claimed.as_ref().ok_or_else(no_claim)?;
        let path = path_of(dir, &slot.id, "bp");
        if !fs::symlink_metadata(&path)?.is_file() {
            return Err(not_a_file(&path));
        }
        read_limited(&path, self.max_bytes)
    }

    /// Adopts, releases or removes the copy `window` has claimed.
    pub fn settle(&self, window: &str, action: SettleAction) -> Result<(), FsError> {
        let slots = self.window(window);
        let mut slots = lock(&slots);
        let dir = self.dir()?;
        let slot = slots.claimed.take().ok_or_else(no_claim)?;
        match action {
            // An earlier own copy is released with its files kept.
            SettleAction::Adopt => slots.own = Some(slot),
            SettleAction::Release => drop(slot),
            SettleAction::Remove => self.remove_copy(dir, slot)?,
        }
        Ok(())
    }

    /// Writes `window`'s own copy, replacing the previous one.
    pub fn write(&self, window: &str, request: &RecoveryWrite<'_>) -> Result<(), FsError> {
        let slots = self.window(window);
        let mut slots = lock(&slots);
        let dir = self.dir()?;
        // Before anything touches the disk.
        if request.bytes.len() as u64 > self.max_bytes {
            return Err(FsError::new(FsErrorCode::TooLarge));
        }
        create_dir(dir)?;
        // Someone may have emptied the folder: a lock on a deleted file protects nothing.
        if slots
            .own
            .as_ref()
            .is_some_and(|slot| regular(&path_of(dir, &slot.id, "lock")).is_none())
        {
            slots.own = None;
        }
        let slot = match &mut slots.own {
            Some(slot) => slot,
            empty => empty.insert(self.create_slot(dir)?),
        };
        self.write_file(&path_of(dir, &slot.id, "bp"), request.bytes)?;
        let meta = format!(
            "{META_HEADER}\n{}\n{}\n",
            request.saved_at,
            request.name.as_deref().unwrap_or("")
        );
        self.write_file(&path_of(dir, &slot.id, "meta"), meta.as_bytes())
    }

    /// Deletes `window`'s own copy, if any. The slot and its lock stay for the next write.
    pub fn clear(&self, window: &str) -> Result<(), FsError> {
        let slots = self.window(window);
        let slots = lock(&slots);
        let dir = self.dir()?;
        if let Some(slot) = &slots.own {
            self.delete_file(&path_of(dir, &slot.id, "bp"))?;
            self.delete_file(&path_of(dir, &slot.id, "meta"))?;
        }
        Ok(())
    }

    /// Drops what `window` holds, keeping the files: its page was reloaded or it was closed.
    /// Doesn't block on a write in flight; that write releases the locks when it ends.
    pub fn forget_window(&self, window: &str) {
        let removed = lock(&self.windows).remove(window);
        // Dropped outside the map lock.
        drop(removed);
    }

    fn window(&self, label: &str) -> Arc<Mutex<WindowSlots>> {
        Arc::clone(lock(&self.windows).entry(label.to_owned()).or_default())
    }

    fn dir(&self) -> Result<&Path, FsError> {
        self.dir
            .as_deref()
            .ok_or_else(|| FsError::with_detail(FsErrorCode::Io, "there is no recovery folder"))
    }

    fn write_file(&self, path: &Path, bytes: &[u8]) -> Result<(), FsError> {
        // `write_atomic` writes through links; nothing here may be one.
        match fs::symlink_metadata(path) {
            Ok(meta) if !meta.is_file() => return Err(not_a_file(path)),
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error.into()),
            _ => {}
        }
        let options = WriteOptions {
            max_bytes: self.max_bytes,
            hooks: &NoHooks,
            accept: &[],
        };
        write_atomic_with(path, bytes, &options)
    }

    /// A new id with its `.lock` created and locked.
    fn create_slot(&self, dir: &Path) -> Result<Slot, FsError> {
        for _ in 0..CREATE_ATTEMPTS {
            let id = self.new_id();
            let path = path_of(dir, &id, "lock");
            let file = match OpenOptions::new()
                .read(true)
                .write(true)
                .create_new(true)
                .open(&path)
            {
                Ok(file) => file,
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(error) => return Err(error.into()),
            };
            // A claim tidying the folder can get here first and delete the file, since it has no
            // `.bp` yet; then another id is taken.
            if try_lock(&file)? && regular(&path).is_some() {
                return Ok(self.slot(id, file));
            }
        }
        Err(FsError::with_detail(
            FsErrorCode::Io,
            "could not lock a new recovery file",
        ))
    }

    /// Locks an existing copy's `.lock`, creating it if missing. `None` if something else holds
    /// it, or it isn't a file of ours.
    fn lock_existing(&self, dir: &Path, id: &str) -> Result<Option<Slot>, FsError> {
        // Asked first: some network file systems let one process lock a file twice.
        if lock(&self.held).contains(id) {
            return Ok(None);
        }
        let path = path_of(dir, id, "lock");
        match fs::symlink_metadata(&path) {
            Ok(meta) if !meta.is_file() => return Ok(None),
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error.into()),
            _ => {}
        }
        let file = match OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(&path)
        {
            Ok(file) => file,
            // Windows: the file is being deleted by its last owner.
            Err(error) if error.kind() == io::ErrorKind::PermissionDenied => return Ok(None),
            Err(error) => return Err(error.into()),
        };
        if !try_lock(&file)? || regular(&path).is_none() {
            return Ok(None);
        }
        Ok(Some(self.slot(id.to_owned(), file)))
    }

    fn slot(&self, id: String, file: File) -> Slot {
        lock(&self.held).insert(id.clone());
        Slot {
            id,
            file,
            held: Arc::clone(&self.held),
        }
    }

    /// Deletes a `.lock` and `.meta` that have no `.bp`, unless a window owns them.
    fn sweep(&self, dir: &Path, id: &str) -> Result<(), FsError> {
        let Some(slot) = self.lock_existing(dir, id)? else {
            return Ok(());
        };
        // Its owner may have written it and gone since the folder was listed.
        match fs::symlink_metadata(path_of(dir, id, "bp")) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => self.remove_copy(dir, slot),
            Err(error) => Err(error.into()),
            Ok(_) => Ok(()),
        }
    }

    /// Deletes a regular file. Anything else, or nothing, is left alone.
    fn delete_file(&self, path: &Path) -> Result<(), FsError> {
        if regular(path).is_none() {
            return Ok(());
        }
        match (self.remove_file)(path) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error.into()),
            _ => Ok(()),
        }
    }

    /// Deletes all three files of a locked copy. The lock file is closed first, because Windows
    /// may not delete an open file.
    fn remove_copy(&self, dir: &Path, slot: Slot) -> Result<(), FsError> {
        self.delete_file(&path_of(dir, &slot.id, "bp"))?;
        self.delete_file(&path_of(dir, &slot.id, "meta"))?;
        let lock_path = path_of(dir, &slot.id, "lock");
        drop(slot);
        // If this fails, a later claim sweeps it.
        let _ = self.delete_file(&lock_path);
        Ok(())
    }

    /// `<pid>-<nanoseconds>-<counter>` in hex: unique, and never shown to the page.
    fn new_id(&self) -> String {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |age| age.as_nanos());
        format!(
            "{:x}-{nanos:x}-{:x}",
            std::process::id(),
            self.counter.fetch_add(1, Ordering::Relaxed)
        )
    }
}

fn log_cleanup_failure(result: Result<(), FsError>) {
    if let Err(error) = result {
        eprintln!("bp-fs: could not tidy the recovery folder: {error}");
    }
}

fn no_claim() -> FsError {
    FsError::with_detail(FsErrorCode::NotFound, "no recovery copy is claimed")
}

fn not_a_file(path: &Path) -> FsError {
    FsError::with_detail(
        FsErrorCode::Io,
        format!("not a regular file: {}", path.display()),
    )
}

/// `false` if someone else holds the lock.
fn try_lock(file: &File) -> Result<bool, FsError> {
    match file.try_lock() {
        Ok(()) => Ok(true),
        Err(TryLockError::WouldBlock) => Ok(false),
        Err(TryLockError::Error(error)) => Err(error.into()),
    }
}

/// Creates `dir` and its parents, private to the user on Unix.
pub(crate) fn create_dir(dir: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(dir)
}

fn path_of(dir: &Path, id: &str, extension: &str) -> PathBuf {
    dir.join(format!("{id}.{extension}"))
}

/// The metadata of `path` if it is a regular file itself, not a link to one.
fn regular(path: &Path) -> Option<Metadata> {
    fs::symlink_metadata(path)
        .ok()
        .filter(|meta| meta.is_file())
}

/// The id and extension of a name matching `^[0-9a-f-]{1,64}\.(bp|meta|lock)$`.
fn parse_file_name(name: &str) -> Option<(&str, &str)> {
    let (id, extension) = name.split_once('.')?;
    let id_is_valid = (1..=MAX_ID_LEN).contains(&id.len())
        && id
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f' | b'-'));
    (id_is_valid && matches!(extension, "bp" | "meta" | "lock")).then_some((id, extension))
}

#[derive(Default)]
struct Listing {
    /// Ids with anything named `<id>.bp`.
    copies: BTreeSet<String>,
    /// Ids whose `<id>.bp` is a regular file.
    regular_copies: BTreeSet<String>,
    /// Ids with a regular `.meta` or `.lock`.
    others: BTreeSet<String>,
}

/// What is in the folder, deleting stale temp files on the way. `None` if there is no folder yet.
fn list(dir: &Path) -> Result<Option<Listing>, FsError> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    let mut listing = Listing::default();
    for entry in entries {
        let entry = entry?;
        let file_name = entry.file_name();
        let Some(name) = file_name.to_str() else {
            continue;
        };
        let path = entry.path();
        if name.starts_with(".~bp-") && name.ends_with(".tmp") {
            delete_stale_temp(&path);
            continue;
        }
        let Some((id, extension)) = parse_file_name(name) else {
            continue;
        };
        let is_file = regular(&path).is_some();
        if extension == "bp" {
            listing.copies.insert(id.to_owned());
            if is_file {
                listing.regular_copies.insert(id.to_owned());
            }
        } else if is_file {
            listing.others.insert(id.to_owned());
        }
    }
    Ok(Some(listing))
}

fn delete_stale_temp(path: &Path) {
    let stale = regular(path)
        .and_then(|meta| meta.modified().ok())
        .and_then(|modified| SystemTime::now().duration_since(modified).ok())
        .is_some_and(|age| age > STALE_TEMP);
    if stale {
        let _ = fs::remove_file(path);
    }
}

/// The name and `savedAt` of a copy. `.meta` is only a hint: if it is missing, damaged or older
/// than the `.bp` (a crash between the two writes), there is no name and the time is the
/// `.bp` file's.
fn read_hint(dir: &Path, id: &str, copy: &Metadata) -> (Option<String>, u64) {
    let modified = copy.modified().ok();
    parse_meta_file(&path_of(dir, id, "meta"), modified).unwrap_or_else(|| {
        let millis = modified
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |age| u64::try_from(age.as_millis()).unwrap_or(0));
        (None, millis)
    })
}

fn parse_meta_file(
    path: &Path,
    copy_modified: Option<SystemTime>,
) -> Option<(Option<String>, u64)> {
    let meta = regular(path)?;
    if meta.len() > MAX_META_BYTES || meta.modified().ok()? < copy_modified? {
        return None;
    }
    let mut text = String::new();
    File::open(path)
        .ok()?
        .take(MAX_META_BYTES)
        .read_to_string(&mut text)
        .ok()?;
    parse_meta(&text)
}

fn parse_meta(text: &str) -> Option<(Option<String>, u64)> {
    let mut lines = text.strip_suffix('\n')?.split('\n');
    let (header, saved_at, name) = (lines.next()?, lines.next()?, lines.next()?);
    if header != META_HEADER || lines.next().is_some() {
        return None;
    }
    let saved_at = parse_saved_at(saved_at.as_bytes())?;
    if name.is_empty() {
        return Some((None, saved_at));
    }
    is_valid_recovery_name(name).then(|| (Some(name.to_owned()), saved_at))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn too_large_is_refused_before_any_file_exists() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("recovery");
        let store = RecoveryStore::with_limit(Some(dir.clone()), 4);
        let request = RecoveryWrite {
            saved_at: 1,
            name: None,
            bytes: b"12345",
        };

        let error = store.write("main", &request).unwrap_err();

        assert_eq!(error.code, FsErrorCode::TooLarge);
        assert!(!dir.exists());
    }

    #[test]
    fn a_file_that_cannot_be_deleted_does_not_fail_the_claim() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().to_path_buf();
        let mut store = RecoveryStore::with_limit(Some(dir.clone()), 4);
        store.remove_file = |path| {
            if path
                .file_name()
                .is_some_and(|n| n.to_string_lossy().starts_with("bad"))
            {
                return Err(io::ErrorKind::PermissionDenied.into());
            }
            fs::remove_file(path)
        };
        fs::write(dir.join("bad.meta"), "stray").unwrap(); // swept first
        fs::write(dir.join("aa.bp"), "good").unwrap();
        fs::write(dir.join("bad0.bp"), "too large").unwrap();
        // The over-limit copy is the newest, so it is tried before the good one.
        File::options()
            .write(true)
            .open(dir.join("bad0.bp"))
            .unwrap()
            .set_modified(SystemTime::now() + Duration::from_secs(60))
            .unwrap();

        let claim = store.claim("main").unwrap().expect("the good copy");

        assert_eq!(claim.byte_length, 4);
        assert!(dir.join("bad.meta").exists());
        assert!(dir.join("bad0.bp").exists());
    }

    #[test]
    fn file_names_of_copies() {
        let longest = "a".repeat(64);
        for good in ["0-1.bp", "abc-def.meta", "9.lock", &format!("{longest}.bp")] {
            assert!(parse_file_name(good).is_some(), "{good}");
        }
        for bad in [
            ".bp",
            "a.txt",
            "A.bp",
            "g.bp",
            "a.bp.bak",
            "a_b.bp",
            "a",
            &format!("{longest}a.bp"),
        ] {
            assert!(parse_file_name(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn meta_table() {
        let good = |name: Option<&str>| Some((name.map(str::to_owned), 5));
        assert_eq!(parse_meta("bp-recovery 1\n5\nA.bp\n"), good(Some("A.bp")));
        assert_eq!(parse_meta("bp-recovery 1\n5\n\n"), good(None));
        for bad in [
            "",
            "bp-recovery 1\n5\nA.bp",
            "bp-recovery 1\n5\n",
            "bp-recovery 2\n5\nA.bp\n",
            "bp-recovery 1\nfive\nA.bp\n",
            "bp-recovery 1\n5\nA.bp\nmore\n",
            "bp-recovery 1\n5\nA\u{202e}.bp\n",
        ] {
            assert_eq!(parse_meta(bad), None, "{bad:?}");
        }
    }
}
