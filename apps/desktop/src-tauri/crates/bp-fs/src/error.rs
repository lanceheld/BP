//! `FsError` and the mapping from `io::Error` (ADR 0013 §1 and §2).

use std::fmt;
use std::io;

/// Stable error codes shared with `PlatformFsErrorCode` in `@bp/platform`.
/// (`unsupported` was TypeScript-only until the recent files store needed it, ADR 0022 §8.)
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FsErrorCode {
    /// The grant id is unknown to this session.
    NotGranted,
    NotFound,
    PermissionDenied,
    NoSpace,
    /// The target is held open by another process (Windows rename retries ran out).
    InUse,
    /// Over the byte limit (`MAX_FILE_BYTES`).
    TooLarge,
    /// Anything else; `detail` has the OS message.
    Io,
    /// This build or store can't do it: a file the recent files list can't keep (ADR 0022 §8).
    Unsupported,
}

impl FsErrorCode {
    /// Every code, in wire order.
    pub const ALL: [FsErrorCode; 8] = [
        Self::NotGranted,
        Self::NotFound,
        Self::PermissionDenied,
        Self::NoSpace,
        Self::InUse,
        Self::TooLarge,
        Self::Io,
        Self::Unsupported,
    ];

    /// The wire form, e.g. `"no_space"`.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::NotGranted => "not_granted",
            Self::NotFound => "not_found",
            Self::PermissionDenied => "permission_denied",
            Self::NoSpace => "no_space",
            Self::InUse => "in_use",
            Self::TooLarge => "too_large",
            Self::Io => "io",
            Self::Unsupported => "unsupported",
        }
    }

    fn default_message(self) -> &'static str {
        match self {
            Self::NotGranted => "File access was not granted",
            Self::NotFound => "File or folder not found",
            Self::PermissionDenied => "Permission denied",
            Self::NoSpace => "Not enough disk space",
            Self::InUse => "File is in use by another program",
            Self::TooLarge => "File is too large",
            Self::Io => "File operation failed",
            Self::Unsupported => "Not supported",
        }
    }
}

impl fmt::Display for FsErrorCode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// A file access failure. `code` is the stable contract; `message` is short English for logs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FsError {
    pub code: FsErrorCode,
    pub message: String,
    /// The OS message, when there is one.
    pub detail: Option<String>,
}

impl FsError {
    /// An error with the code's default message and no detail.
    pub fn new(code: FsErrorCode) -> Self {
        Self {
            code,
            message: code.default_message().to_owned(),
            detail: None,
        }
    }

    pub fn with_detail(code: FsErrorCode, detail: impl Into<String>) -> Self {
        Self {
            detail: Some(detail.into()),
            ..Self::new(code)
        }
    }
}

impl fmt::Display for FsError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code, self.message)?;
        if let Some(detail) = &self.detail {
            write!(f, " ({detail})")?;
        }
        Ok(())
    }
}

impl std::error::Error for FsError {}

impl From<io::Error> for FsError {
    fn from(error: io::Error) -> Self {
        Self::with_detail(code_for(&error), error.to_string())
    }
}

#[cfg(unix)]
mod raw {
    pub const EROFS: i32 = 30;
    pub const ENOSPC: i32 = 28;
    #[cfg(any(target_os = "linux", target_os = "android"))]
    pub const EDQUOT: i32 = 122;
    #[cfg(not(any(target_os = "linux", target_os = "android")))]
    pub const EDQUOT: i32 = 69;
}

/// Windows error codes. Compiled on every OS so the Windows rename policy in `atomic.rs` can be
/// tested anywhere (`raw_os_error()` returns the number as is).
pub(crate) mod win {
    pub const ERROR_ACCESS_DENIED: i32 = 5;
    pub const ERROR_SHARING_VIOLATION: i32 = 32;
    pub const ERROR_LOCK_VIOLATION: i32 = 33;
    #[cfg_attr(not(windows), allow(dead_code))]
    pub const ERROR_HANDLE_DISK_FULL: i32 = 39;
    #[cfg_attr(not(windows), allow(dead_code))]
    pub const ERROR_DISK_FULL: i32 = 112;
}

/// Maps an `io::Error` to a stable code. Raw OS codes are checked before `kind()`
/// because they cover more than `ErrorKind::StorageFull` and `ReadOnlyFilesystem` (EDQUOT,
/// the Windows locking codes).
pub(crate) fn code_for(error: &io::Error) -> FsErrorCode {
    if let Some(code) = error.raw_os_error().and_then(code_for_raw) {
        return code;
    }
    match error.kind() {
        io::ErrorKind::NotFound => FsErrorCode::NotFound,
        io::ErrorKind::PermissionDenied => FsErrorCode::PermissionDenied,
        _ => FsErrorCode::Io,
    }
}

#[cfg(unix)]
fn code_for_raw(code: i32) -> Option<FsErrorCode> {
    match code {
        raw::EROFS => Some(FsErrorCode::PermissionDenied),
        raw::ENOSPC | raw::EDQUOT => Some(FsErrorCode::NoSpace),
        _ => None,
    }
}

#[cfg(windows)]
fn code_for_raw(code: i32) -> Option<FsErrorCode> {
    match code {
        win::ERROR_HANDLE_DISK_FULL | win::ERROR_DISK_FULL => Some(FsErrorCode::NoSpace),
        win::ERROR_SHARING_VIOLATION | win::ERROR_LOCK_VIOLATION => Some(FsErrorCode::InUse),
        _ => None,
    }
}

#[cfg(not(any(unix, windows)))]
fn code_for_raw(_code: i32) -> Option<FsErrorCode> {
    None
}

/// Windows errors that antivirus or indexers cause while briefly holding the rename target.
/// Access-denied is retried too, because a locked file can report it.
pub(crate) fn is_transient_lock(raw: Option<i32>) -> bool {
    matches!(
        raw,
        Some(win::ERROR_ACCESS_DENIED | win::ERROR_SHARING_VIOLATION | win::ERROR_LOCK_VIOLATION)
    )
}

/// The code for a Windows rename that still fails after the retries: a sharing or lock
/// violation is `in_use`; access-denied is `permission_denied` (for example a read-only or
/// ACL-protected target), never `in_use`.
pub(crate) fn rename_exhausted(error: io::Error) -> FsError {
    match error.raw_os_error() {
        Some(win::ERROR_SHARING_VIOLATION | win::ERROR_LOCK_VIOLATION) => {
            FsError::with_detail(FsErrorCode::InUse, error.to_string())
        }
        Some(win::ERROR_ACCESS_DENIED) => {
            FsError::with_detail(FsErrorCode::PermissionDenied, error.to_string())
        }
        _ => error.into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn raw_code(code: i32) -> FsErrorCode {
        FsError::from(io::Error::from_raw_os_error(code)).code
    }

    #[cfg(unix)]
    #[test]
    fn maps_unix_raw_os_errors() {
        let table: &[(i32, FsErrorCode)] = &[
            (2, FsErrorCode::NotFound),          // ENOENT
            (13, FsErrorCode::PermissionDenied), // EACCES
            (1, FsErrorCode::PermissionDenied),  // EPERM
            (raw::EROFS, FsErrorCode::PermissionDenied),
            (raw::ENOSPC, FsErrorCode::NoSpace),
            (raw::EDQUOT, FsErrorCode::NoSpace),
            (5, FsErrorCode::Io),  // EIO
            (21, FsErrorCode::Io), // EISDIR
        ];
        for &(errno, expected) in table {
            assert_eq!(raw_code(errno), expected, "errno {errno}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn maps_windows_raw_os_errors() {
        let table: &[(i32, FsErrorCode)] = &[
            (2, FsErrorCode::NotFound), // ERROR_FILE_NOT_FOUND
            (3, FsErrorCode::NotFound), // ERROR_PATH_NOT_FOUND
            (win::ERROR_ACCESS_DENIED, FsErrorCode::PermissionDenied),
            (win::ERROR_SHARING_VIOLATION, FsErrorCode::InUse),
            (win::ERROR_LOCK_VIOLATION, FsErrorCode::InUse),
            (win::ERROR_HANDLE_DISK_FULL, FsErrorCode::NoSpace),
            (win::ERROR_DISK_FULL, FsErrorCode::NoSpace),
            (1117, FsErrorCode::Io), // ERROR_IO_DEVICE
        ];
        for &(code, expected) in table {
            assert_eq!(raw_code(code), expected, "error {code}");
        }
    }

    #[test]
    fn io_errors_keep_the_os_message_as_detail() {
        let error = FsError::from(io::Error::other("disk on fire"));
        assert_eq!(error.code, FsErrorCode::Io);
        assert_eq!(error.message, "File operation failed");
        assert_eq!(error.detail.as_deref(), Some("disk on fire"));
    }

    /// Every errno the OS can return maps to something other than `in_use` (Windows only)
    /// and `too_large` (a size check, never an OS error).
    #[cfg(unix)]
    #[test]
    fn unix_errors_never_map_to_in_use_or_too_large() {
        for errno in 0..=256 {
            let code = raw_code(errno);
            assert_ne!(code, FsErrorCode::InUse, "errno {errno}");
            assert_ne!(code, FsErrorCode::TooLarge, "errno {errno}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn windows_errors_never_map_to_too_large_and_only_32_33_to_in_use() {
        for code in 0..=1500 {
            let mapped = raw_code(code);
            assert_ne!(mapped, FsErrorCode::TooLarge, "error {code}");
            if mapped == FsErrorCode::InUse {
                assert!(matches!(code, 32 | 33), "error {code}");
            }
        }
    }

    #[test]
    fn windows_rename_policy_runs_on_every_os() {
        let err = io::Error::from_raw_os_error;
        assert!(is_transient_lock(Some(5)));
        assert!(is_transient_lock(Some(32)));
        assert!(is_transient_lock(Some(33)));
        assert!(!is_transient_lock(Some(2)));
        assert!(!is_transient_lock(Some(112)));
        assert!(!is_transient_lock(None));
        assert_eq!(rename_exhausted(err(32)).code, FsErrorCode::InUse);
        assert_eq!(rename_exhausted(err(33)).code, FsErrorCode::InUse);
        assert_eq!(rename_exhausted(err(5)).code, FsErrorCode::PermissionDenied);
        assert_eq!(
            rename_exhausted(io::Error::other("x")).code,
            FsErrorCode::Io
        );
    }

    /// Ties `FsErrorCode` to `PlatformFsErrorCode`: both sides read the same fixture.
    #[test]
    fn wire_codes_match_the_shared_fixture() {
        const FIXTURE: &str =
            include_str!("../../../../../../packages/platform/src/fs-error-codes.json");
        let list = |key: &str| -> Vec<String> {
            let start = FIXTURE.find(&format!("\"{key}\"")).expect(key);
            let open = start + FIXTURE[start..].find('[').unwrap();
            let close = open + FIXTURE[open..].find(']').unwrap();
            FIXTURE[open + 1..close]
                .split(',')
                .map(|s| s.trim().trim_matches('"').to_owned())
                .filter(|s| !s.is_empty())
                .collect()
        };
        let wire: Vec<String> = FsErrorCode::ALL
            .iter()
            .map(|c| c.as_str().to_owned())
            .collect();
        assert_eq!(wire, list("shared"));
        assert_eq!(list("tsOnly"), Vec::<String>::new());
        let mut unique = wire.clone();
        unique.sort();
        unique.dedup();
        assert_eq!(unique.len(), wire.len());
    }

    #[test]
    fn display_includes_code_message_and_detail() {
        let error = FsError::with_detail(FsErrorCode::NoSpace, "ENOSPC");
        assert_eq!(
            error.to_string(),
            "no_space: Not enough disk space (ENOSPC)"
        );
        assert_eq!(
            FsError::new(FsErrorCode::TooLarge).to_string(),
            "too_large: File is too large"
        );
    }
}
