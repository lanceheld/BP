//! Bounded read (ADR 0013 §2).

use std::fs::File;
use std::io::Read;
use std::path::Path;

use crate::error::{FsError, FsErrorCode};

/// Reads `path`, refusing files over `max_bytes`. The length is checked up front, and the
/// read is capped at `max_bytes + 1` in case the file grows while it is being read.
pub fn read_limited(path: &Path, max_bytes: u64) -> Result<Vec<u8>, FsError> {
    let file = File::open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() {
        return Err(FsError::with_detail(
            FsErrorCode::Io,
            format!("not a regular file: {}", path.display()),
        ));
    }
    if meta.len() > max_bytes {
        return Err(FsError::new(FsErrorCode::TooLarge));
    }
    let mut bytes = Vec::with_capacity(usize::try_from(meta.len()).unwrap_or(0));
    file.take(max_bytes.saturating_add(1))
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > max_bytes {
        return Err(FsError::new(FsErrorCode::TooLarge));
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn exact_size_passes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("doc.bp");
        fs::write(&path, b"12345678").unwrap();

        assert_eq!(read_limited(&path, 8).unwrap(), b"12345678");
    }

    #[test]
    fn one_byte_over_is_too_large() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("doc.bp");
        fs::write(&path, b"123456789").unwrap();

        assert_eq!(
            read_limited(&path, 8).unwrap_err().code,
            FsErrorCode::TooLarge
        );
    }

    #[test]
    fn missing_file_is_not_found() {
        let dir = tempfile::tempdir().unwrap();

        let error = read_limited(&dir.path().join("missing.bp"), 8).unwrap_err();

        assert_eq!(error.code, FsErrorCode::NotFound);
    }

    #[cfg(unix)]
    #[test]
    fn a_directory_is_not_a_file() {
        let dir = tempfile::tempdir().unwrap();

        let error = read_limited(dir.path(), 8).unwrap_err();

        assert_eq!(error.code, FsErrorCode::Io);
    }
}
