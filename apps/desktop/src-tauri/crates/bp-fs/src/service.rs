//! Grant table, dialog seam and the service the Tauri commands wrap (ADR 0013 §3).

use std::collections::HashMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use crate::atomic::{write_atomic, MAX_FILE_BYTES};
use crate::error::{FsError, FsErrorCode};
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

/// Paths the user picked in a dialog this session, by id. Only `FsService`'s dialog methods
/// add entries, so the frontend can never name a path itself. Never persisted.
#[derive(Debug, Default)]
pub struct Grants {
    table: Mutex<GrantTable>,
}

#[derive(Debug, Default)]
struct GrantTable {
    last_id: u64,
    paths: HashMap<u64, PathBuf>,
}

impl Grants {
    pub fn new() -> Self {
        Self::default()
    }

    /// The path for `id`, if this session granted it.
    pub fn path(&self, id: u64) -> Option<PathBuf> {
        self.lock().paths.get(&id).cloned()
    }

    /// Crate-private on purpose: see the type docs.
    fn insert(&self, path: PathBuf) -> u64 {
        let mut table = self.lock();
        table.last_id += 1;
        let id = table.last_id;
        table.paths.insert(id, path);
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
        Some(self.grant(path))
    }

    /// Shows the Save dialog and grants the chosen path (nothing is written).
    ///
    /// If the path has none of the accepted extensions, the first one is appended. If that
    /// path already exists, the dialog is shown again with the new name filled in, so the
    /// OS overwrite prompt covers it.
    pub fn save_dialog(&self, suggested_name: &str, accept: &[FileType]) -> Option<GrantedFile> {
        let default_ext = accept.iter().flat_map(|t| t.extensions.iter()).next();
        let mut name = suggested_name.to_owned();
        loop {
            let picked = self.dialogs.pick_save(&name, accept)?;
            let Some(ext) = default_ext.filter(|_| !has_accepted_extension(&picked, accept)) else {
                return Some(self.grant(picked));
            };
            let with_ext = append_extension(&picked, ext);
            if !with_ext.exists() {
                return Some(self.grant(with_ext));
            }
            name = file_name(&with_ext);
        }
    }

    pub fn read(&self, id: u64) -> Result<Vec<u8>, FsError> {
        read_limited(&self.granted(id)?, MAX_FILE_BYTES)
    }

    pub fn write(&self, id: u64, bytes: &[u8]) -> Result<(), FsError> {
        write_atomic(&self.granted(id)?, bytes)
    }

    fn granted(&self, id: u64) -> Result<PathBuf, FsError> {
        self.grants
            .path(id)
            .ok_or_else(|| FsError::new(FsErrorCode::NotGranted))
    }

    fn grant(&self, path: PathBuf) -> GrantedFile {
        let name = file_name(&path);
        let id = self.grants.insert(path.clone());
        GrantedFile { id, name, path }
    }
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn has_accepted_extension(path: &Path, accept: &[FileType]) -> bool {
    let Some(ext) = path.extension().map(|e| e.to_string_lossy()) else {
        return false;
    };
    accept
        .iter()
        .flat_map(|t| t.extensions.iter())
        .any(|accepted| accepted.eq_ignore_ascii_case(&ext))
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
        assert_eq!(grants.insert(PathBuf::from("/a.bp")), 1);
        assert_eq!(grants.insert(PathBuf::from("/a.bp")), 2);
        assert_eq!(grants.path(2), Some(PathBuf::from("/a.bp")));
        assert_eq!(grants.path(0), None);
        assert_eq!(grants.path(3), None);
    }

    #[test]
    fn accepted_extensions_match_case_insensitively() {
        assert!(has_accepted_extension(Path::new("/d/a.bp"), &bp()));
        assert!(has_accepted_extension(Path::new("/d/a.BP"), &bp()));
        assert!(!has_accepted_extension(Path::new("/d/a.bpx"), &bp()));
        assert!(!has_accepted_extension(Path::new("/d/a"), &bp()));
        assert!(!has_accepted_extension(Path::new("/d/a.bp"), &[]));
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
}
