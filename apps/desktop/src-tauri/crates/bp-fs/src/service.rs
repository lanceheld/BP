//! Grant table, dialog seam and the service the Tauri commands wrap (ADR 0013 §3).

use std::collections::HashMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use crate::atomic::{has_extension, write_atomic_with, NoHooks, WriteOptions, MAX_FILE_BYTES};
use crate::error::{FsError, FsErrorCode};
use crate::ipc::is_bidi_control;
use crate::read::read_limited;

/// A dialog filter. `extensions` have no dot: `["bp"]`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileType {
    pub description: String,
    pub extensions: Vec<String>,
}

/// Native Open and Save dialogs. `None` means the user cancelled.
pub trait DialogProvider {
    fn pick_open(&self, accept: &[FileType]) -> Option<PathBuf>;
    fn pick_save(&self, suggested_name: &str, accept: &[FileType]) -> Option<PathBuf>;
}

/// Paths the user picked in a dialog, by id. Only `FsService`'s dialog methods and
/// `RecentStore::open` (a path a dialog granted before, ADR 0022 §8) add entries, so the frontend
/// can never name a path itself. The table itself is never persisted.
#[derive(Debug, Default)]
pub struct Grants {
    table: Mutex<GrantTable>,
}

#[derive(Debug, Default)]
struct GrantTable {
    last_id: u64,
    grants: HashMap<u64, Grant>,
}

/// A picked path and the extensions its dialog accepted (for the symlink check on write).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Grant {
    pub path: PathBuf,
    pub extensions: Vec<String>,
}

impl Grants {
    pub fn new() -> Self {
        Self::default()
    }

    /// The path for `id`, if this session granted it.
    pub fn path(&self, id: u64) -> Option<PathBuf> {
        self.get(id).map(|grant| grant.path)
    }

    /// The path and accepted extensions for `id`, if this session granted it. The recent files
    /// store copies them (ADR 0022 §8).
    pub fn get(&self, id: u64) -> Option<Grant> {
        self.lock().grants.get(&id).cloned()
    }

    /// Crate-private on purpose: see the type docs. Besides the dialogs, only `RecentStore::open`
    /// calls it, with a path that a dialog granted in this or an earlier session.
    pub(crate) fn insert(&self, path: PathBuf, extensions: Vec<String>) -> u64 {
        let mut table = self.lock();
        table.last_id += 1;
        let id = table.last_id;
        table.grants.insert(id, Grant { path, extensions });
        id
    }

    fn lock(&self) -> MutexGuard<'_, GrantTable> {
        // The table stays consistent even if a holder panicked: every update is one insert.
        self.table
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// A granted file, as returned to the frontend.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GrantedFile {
    pub id: u64,
    /// Base name for the title bar, e.g. `Landing.bp`.
    pub name: String,
    /// Absolute path, for display only.
    pub path: PathBuf,
}

/// File access for the frontend: dialogs grant paths, and reads and writes take grant ids.
pub struct FsService<'a> {
    pub grants: &'a Grants,
    pub dialogs: &'a dyn DialogProvider,
}

impl FsService<'_> {
    /// Shows the Open dialog and grants the picked file.
    pub fn open_dialog(&self, accept: &[FileType]) -> Option<GrantedFile> {
        let path = self.dialogs.pick_open(accept)?;
        Some(self.grant(path, accept))
    }

    /// Shows the Save dialog and grants the chosen path (nothing is written).
    ///
    /// If the path has none of the accepted extensions, the first one is appended. If that
    /// path already exists, the dialog is shown again with the new name filled in, so the
    /// OS overwrite prompt covers it. `suggested_name` comes from the webview, so it is
    /// sanitized first (`sanitize_file_name`).
    pub fn save_dialog(&self, suggested_name: &str, accept: &[FileType]) -> Option<GrantedFile> {
        let extensions = extensions_of(accept);
        let default_ext = extensions.first();
        let mut name = sanitize_file_name(suggested_name);
        loop {
            let picked = self.dialogs.pick_save(&name, accept)?;
            let Some(ext) = default_ext.filter(|_| !has_extension(&picked, &extensions)) else {
                return Some(self.grant(picked, accept));
            };
            let with_ext = append_extension(&picked, ext);
            if !with_ext.exists() {
                return Some(self.grant(with_ext, accept));
            }
            name = file_name(&with_ext);
        }
    }

    pub fn read(&self, id: u64) -> Result<Vec<u8>, FsError> {
        read_limited(&self.granted(id)?.path, MAX_FILE_BYTES)
    }

    /// Writes atomically. If the granted path is a symlink, its real target must have one of
    /// the extensions the granting dialog accepted (ADR 0013 §2).
    pub fn write(&self, id: u64, bytes: &[u8]) -> Result<(), FsError> {
        let grant = self.granted(id)?;
        let options = WriteOptions {
            max_bytes: MAX_FILE_BYTES,
            hooks: &NoHooks,
            accept: &grant.extensions,
        };
        write_atomic_with(&grant.path, bytes, &options)
    }

    fn granted(&self, id: u64) -> Result<Grant, FsError> {
        self.grants
            .get(id)
            .ok_or_else(|| FsError::new(FsErrorCode::NotGranted))
    }

    fn grant(&self, path: PathBuf, accept: &[FileType]) -> GrantedFile {
        let name = file_name(&path);
        let id = self.grants.insert(path.clone(), extensions_of(accept));
        GrantedFile { id, name, path }
    }
}

pub(crate) fn file_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn extensions_of(accept: &[FileType]) -> Vec<String> {
    accept
        .iter()
        .flat_map(|t| t.extensions.iter().cloned())
        .collect()
}

/// Longest suggested name passed to the Save dialog, in bytes (the usual file-name limit).
pub(crate) const MAX_NAME_BYTES: usize = 255;

/// Makes a webview-supplied name safe to prefill: drops path separators, control characters
/// (including NUL) and bidi controls, trims whitespace, caps the length at `MAX_NAME_BYTES` on
/// a character boundary, and falls back to "Untitled" when only dots and spaces are left.
pub(crate) fn sanitize_file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .filter(|&c| !matches!(c, '/' | '\\') && !c.is_control() && !is_bidi_control(c))
        .collect();
    let mut out = String::new();
    for c in cleaned.trim().chars() {
        if out.len() + c.len_utf8() > MAX_NAME_BYTES {
            break;
        }
        out.push(c);
    }
    if out.chars().all(|c| c == '.' || c.is_whitespace()) {
        "Untitled".to_owned()
    } else {
        out
    }
}

/// `name` + `.ext`, keeping any existing dots (`a.v2` becomes `a.v2.bp`).
fn append_extension(path: &Path, ext: &str) -> PathBuf {
    let mut raw: OsString = path.as_os_str().to_owned();
    raw.push(".");
    raw.push(ext);
    PathBuf::from(raw)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bp() -> Vec<FileType> {
        vec![FileType {
            description: "Blank Page document".into(),
            extensions: vec!["bp".into()],
        }]
    }

    #[test]
    fn grant_ids_are_unique_and_start_at_one() {
        let grants = Grants::new();
        assert_eq!(grants.insert(PathBuf::from("/a.bp"), vec![]), 1);
        assert_eq!(grants.insert(PathBuf::from("/a.bp"), vec!["bp".into()]), 2);
        assert_eq!(grants.path(2), Some(PathBuf::from("/a.bp")));
        assert_eq!(grants.get(2).unwrap().extensions, ["bp"]);
        assert_eq!(grants.path(0), None);
        assert_eq!(grants.path(3), None);
    }

    #[test]
    fn extensions_of_flattens_every_filter() {
        let mut accept = bp();
        accept.push(FileType {
            description: "Other".into(),
            extensions: vec!["bpx".into(), "zip".into()],
        });
        assert_eq!(extensions_of(&accept), ["bp", "bpx", "zip"]);
    }

    #[test]
    fn append_extension_keeps_existing_dots() {
        assert_eq!(
            append_extension(Path::new("/d/a.v2"), "bp"),
            PathBuf::from("/d/a.v2.bp")
        );
        assert_eq!(
            append_extension(Path::new("/d/a"), "bp"),
            PathBuf::from("/d/a.bp")
        );
    }

    #[test]
    fn sanitize_file_name_strips_separators_and_control_characters() {
        let table: &[(&str, &str)] = &[
            ("Landing.bp", "Landing.bp"),
            ("../../etc/passwd", "....etcpasswd"),
            ("C:\\Users\\me\\doc.bp", "C:Usersmedoc.bp"),
            ("a\0b\nc\u{7f}.bp", "abc.bp"),
            ("  spaced.bp  ", "spaced.bp"),
            ("", "Untitled"),
            ("/", "Untitled"),
            ("..", "Untitled"),
            (".", "Untitled"),
            ("\0\0", "Untitled"),
        ];
        for &(input, expected) in table {
            assert_eq!(sanitize_file_name(input), expected, "{input:?}");
        }
    }

    #[test]
    fn sanitize_file_name_drops_bidi_controls_and_blanks_dots_and_spaces() {
        let table: &[(&str, &str)] = &[
            ("a\u{202e}pb.bp", "apb.bp"),
            (
                "\u{61c}\u{200e}\u{200f}\u{202a}\u{202b}\u{202c}\u{202d}\u{2066}\u{2067}\u{2068}\u{2069}x",
                "x",
            ),
            ("\u{202e}..", "Untitled"),
            (". . ", "Untitled"),
            ("...", "Untitled"),
            ("..a", "..a"),
            ("a\u{200d}b", "a\u{200d}b"),
        ];
        for &(input, expected) in table {
            assert_eq!(sanitize_file_name(input), expected, "{input:?}");
        }
    }

    #[test]
    fn sanitize_file_name_caps_the_length_on_a_char_boundary() {
        let long = "é".repeat(200); // 400 bytes
        let out = sanitize_file_name(&long);
        assert!(out.len() <= MAX_NAME_BYTES);
        assert_eq!(
            out.len(),
            254,
            "127 two-byte chars fit, the 128th would not"
        );
        assert_eq!(sanitize_file_name(&"a".repeat(300)).len(), MAX_NAME_BYTES);
    }
}
