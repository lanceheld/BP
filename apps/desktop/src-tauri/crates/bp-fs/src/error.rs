//! `FsError` and the mapping from `io::Error` (ADR 0013 §1 and §2).

use std::fmt;
use std::io;

/// Stable error codes shared with `PlatformFsErrorCode` in `@bp/platform`.
/// (`unsupported` exists only on the TypeScript side.)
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
}

impl FsErrorCode {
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

#[cfg(windows)]
mod raw {
    pub const ERROR_ACCESS_DENIED: i32 = 5;
    pub const ERROR_SHARING_VIOLATION: i32 = 32;
    pub const ERROR_LOCK_VIOLATION: i32 = 33;
    pub const ERROR_HANDLE_DISK_FULL: i32 = 39;
    pub const ERROR_DISK_FULL: i32 = 112;
}

/// Maps an `io::Error` to a stable code. Raw OS codes are checked before `kind()`
/// because `ErrorKind::StorageFull`/`ReadOnlyFilesystem` need Rust 1.83 (MSRV is 1.77).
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
        raw::ERROR_HANDLE_DISK_FULL | raw::ERROR_DISK_FULL => Some(FsErrorCode::NoSpace),
        raw::ERROR_SHARING_VIOLATION | raw::ERROR_LOCK_VIOLATION => Some(FsErrorCode::InUse),
        _ => None,
    }
}

#[cfg(not(any(unix, windows)))]
fn code_for_raw(_code: i32) -> Option<FsErrorCode> {
    None
}

/// Windows errors that antivirus or indexers cause while briefly holding the rename target.
#[cfg(windows)]
pub(crate) fn is_transient_lock(error: &io::Error) -> bool {
    matches!(
        error.raw_os_error(),
        Some(raw::ERROR_ACCESS_DENIED | raw::ERROR_SHARING_VIOLATION | raw::ERROR_LOCK_VIOLATION)
    )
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
            (raw::ERROR_ACCESS_DENIED, FsErrorCode::PermissionDenied),
            (raw::ERROR_SHARING_VIOLATION, FsErrorCode::InUse),
            (raw::ERROR_LOCK_VIOLATION, FsErrorCode::InUse),
            (raw::ERROR_HANDLE_DISK_FULL, FsErrorCode::NoSpace),
            (raw::ERROR_DISK_FULL, FsErrorCode::NoSpace),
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

    #[test]
    fn wire_codes_match_the_typescript_union() {
        let codes = [
            FsErrorCode::NotGranted,
            FsErrorCode::NotFound,
            FsErrorCode::PermissionDenied,
            FsErrorCode::NoSpace,
            FsErrorCode::InUse,
            FsErrorCode::TooLarge,
            FsErrorCode::Io,
        ];
        let wire: Vec<&str> = codes.iter().map(|c| c.as_str()).collect();
        assert_eq!(
            wire,
            [
                "not_granted",
                "not_found",
                "permission_denied",
                "no_space",
                "in_use",
                "too_large",
                "io"
            ]
        );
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
