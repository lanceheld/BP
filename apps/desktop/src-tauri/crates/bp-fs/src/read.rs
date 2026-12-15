//! Bounded read (ADR 0013 §2).

use std::fs::{self, File};
use std::io::Read;
use std::path::Path;

use crate::error::{FsError, FsErrorCode};

/// Reads `path`, refusing files over `max_bytes`. The type is checked before opening, so a
/// FIFO or device can't block the open; the length is checked up front, and the read is capped
/// at `max_bytes + 1` in case the file grows while it is being read.
pub fn read_limited(path: &Path, max_bytes: u64) -> Result<Vec<u8>, FsError> {
    require_file(&fs::metadata(path)?, path)?;
    let file = File::open(path)?;
    // Checked again on the handle, in case the path was swapped after the first check.
    let meta = file.metadata()?;
    require_file(&meta, path)?;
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

fn require_file(meta: &fs::Metadata, path: &Path) -> Result<(), FsError> {
    if meta.is_file() {
        Ok(())
    } else {
        Err(FsError::with_detail(
            FsErrorCode::Io,
            format!("not a regular file: {}", path.display()),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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

    #[test]
    fn a_directory_is_not_a_file_on_every_os() {
        let dir = tempfile::tempdir().unwrap();

        let error = read_limited(dir.path(), 8).unwrap_err();

        assert_eq!(error.code, FsErrorCode::Io);
        assert!(error.detail.unwrap().contains("not a regular file"));
    }

    /// Opening a FIFO with no writer blocks forever; the type check must come first.
    #[cfg(unix)]
    #[test]
    fn a_fifo_is_refused_without_blocking() {
        let dir = tempfile::tempdir().unwrap();
        let fifo = dir.path().join("doc.bp");
        let made = std::process::Command::new("mkfifo").arg(&fifo).status();
        if !matches!(made, Ok(status) if status.success()) {
            eprintln!("SKIPPED a_fifo_is_refused_without_blocking: mkfifo is not available");
            return;
        }
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _ = tx.send(read_limited(&fifo, 8));
        });

        let result = rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("read_limited blocked on a FIFO");

        assert_eq!(result.unwrap_err().code, FsErrorCode::Io);
    }
}
