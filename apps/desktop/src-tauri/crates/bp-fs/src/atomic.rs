//! Atomic write: temp file in the target's directory, fsync, rename (ADR 0013 §2).

use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use crate::error::{FsError, FsErrorCode};

/// Largest file BP writes or reads: 1 GiB, equal to `DEFAULT_LIMITS.maxFileBytes` in `@bp/io`,
/// so BP never writes a file it refuses to open.
pub const MAX_FILE_BYTES: u64 = 1 << 30;

/// Attempts at finding an unused temp name before giving up.
const TEMP_ATTEMPTS: u32 = 16;

/// Process-wide counter for temp names.
static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Points in `write_atomic_with` where a test can inject a failure.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Step {
    /// The temp file exists and is empty.
    TempCreated,
    /// The first half of the bytes is written.
    HalfWritten,
    /// All bytes are written, not yet synced.
    BeforeSync,
    /// The temp file is synced and closed.
    BeforeRename,
    /// Stands in for the rename itself failing.
    RenameFailed,
}

/// Failure injection. Production passes `NoHooks`; only this crate's `#[cfg(test)]` code
/// can pass anything else, so release builds have no test switch.
pub(crate) trait WriteHooks {
    fn at(&self, step: Step) -> io::Result<()>;
}

pub(crate) struct NoHooks;

impl WriteHooks for NoHooks {
    fn at(&self, _step: Step) -> io::Result<()> {
        Ok(())
    }
}

pub(crate) struct WriteOptions<'a> {
    pub max_bytes: u64,
    pub hooks: &'a dyn WriteHooks,
}

/// Replaces `target` with `bytes` so that, after any failure, `target` is either untouched
/// or fully replaced, and no temp file is left behind.
///
/// A symlinked `target` is written through, so the link survives.
pub fn write_atomic(target: &Path, bytes: &[u8]) -> Result<(), FsError> {
    write_atomic_with(
        target,
        bytes,
        &WriteOptions {
            max_bytes: MAX_FILE_BYTES,
            hooks: &NoHooks,
        },
    )
}

pub(crate) fn write_atomic_with(
    target: &Path,
    bytes: &[u8],
    opts: &WriteOptions<'_>,
) -> Result<(), FsError> {
    // 1. Size check before anything touches the disk.
    if bytes.len() as u64 > opts.max_bytes {
        return Err(FsError::new(FsErrorCode::TooLarge));
    }

    // 2. Resolve the real target; its parent is the working directory.
    let (real, existing) = resolve_target(target)?;
    let dir = parent_dir(&real);

    // 3. Temp file in the same directory, created with O_EXCL.
    let (file, temp) = create_temp(dir, &TEMP_COUNTER)?;
    let mut guard = TempGuard::new(temp);

    // 4. Write in two halves, carry over the permission bits, sync, close.
    {
        // Rebound after `guard`, so on any early return the file is closed before the guard
        // deletes it (Windows can't delete an open file).
        let mut file = file;
        opts.hooks.at(Step::TempCreated)?;
        let (first, second) = bytes.split_at(bytes.len() / 2);
        file.write_all(first)?;
        opts.hooks.at(Step::HalfWritten)?;
        file.write_all(second)?;
        #[cfg(unix)]
        if let Some(meta) = &existing {
            file.set_permissions(meta.permissions())?;
        }
        opts.hooks.at(Step::BeforeSync)?;
        file.sync_all()?;
    }
    #[cfg(not(unix))]
    let _ = existing;

    // 5. Rename over the target.
    opts.hooks.at(Step::BeforeRename)?;
    rename(&guard.path, &real, opts.hooks)?;
    guard.disarm();

    // 6. Make the rename durable. The new content is already in place, so a failure here
    //    is logged, not returned.
    sync_dir(dir);
    Ok(())
}

/// Follows symlinks to the real target. A missing target is a new file at `target`.
fn resolve_target(target: &Path) -> Result<(PathBuf, Option<fs::Metadata>), FsError> {
    match fs::canonicalize(target) {
        Ok(real) => {
            let meta = fs::metadata(&real)?;
            if !meta.is_file() {
                return Err(FsError::with_detail(
                    FsErrorCode::Io,
                    format!("not a regular file: {}", real.display()),
                ));
            }
            Ok((real, Some(meta)))
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok((target.to_path_buf(), None)),
        Err(error) => Err(error.into()),
    }
}

fn parent_dir(path: &Path) -> &Path {
    match path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent,
        _ => Path::new("."),
    }
}

/// `.~bp-<pid>-<n>.tmp`: avoids the target's base name (so long names stay under 255 bytes)
/// and is hidden on macOS and Linux.
fn temp_name(n: u64) -> String {
    format!(".~bp-{}-{n}.tmp", std::process::id())
}

fn create_temp(dir: &Path, counter: &AtomicU64) -> io::Result<(File, PathBuf)> {
    let mut last = None;
    for _ in 0..TEMP_ATTEMPTS {
        let path = dir.join(temp_name(counter.fetch_add(1, Ordering::Relaxed)));
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(file) => return Ok((file, path)),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => last = Some(error),
            Err(error) => return Err(error),
        }
    }
    Err(last
        .unwrap_or_else(|| io::Error::new(io::ErrorKind::AlreadyExists, "no free temp file name")))
}

/// Deletes the temp file unless disarmed (best effort; also runs on panic).
struct TempGuard {
    path: PathBuf,
    armed: bool,
}

impl TempGuard {
    fn new(path: PathBuf) -> Self {
        Self { path, armed: true }
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for TempGuard {
    fn drop(&mut self) {
        if self.armed {
            let _ = fs::remove_file(&self.path);
        }
    }
}

#[cfg(not(windows))]
fn rename(from: &Path, to: &Path, hooks: &dyn WriteHooks) -> Result<(), FsError> {
    hooks
        .at(Step::RenameFailed)
        .and_then(|()| fs::rename(from, to))?;
    Ok(())
}

/// Windows: antivirus or indexers briefly holding the target fail the rename with
/// access-denied or sharing-violation, so retry with backoff, then report `in_use`.
#[cfg(windows)]
fn rename(from: &Path, to: &Path, hooks: &dyn WriteHooks) -> Result<(), FsError> {
    use crate::error::is_transient_lock;
    use std::time::Duration;

    const BACKOFF_MS: [u64; 5] = [20, 40, 80, 160, 320];
    let attempt = || {
        hooks
            .at(Step::RenameFailed)
            .and_then(|()| fs::rename(from, to))
    };
    let mut result = attempt();
    for delay in BACKOFF_MS {
        match &result {
            Err(error) if is_transient_lock(error) => {
                std::thread::sleep(Duration::from_millis(delay));
                result = attempt();
            }
            _ => break,
        }
    }
    result.map_err(|error| {
        if is_transient_lock(&error) {
            FsError::with_detail(FsErrorCode::InUse, error.to_string())
        } else {
            error.into()
        }
    })
}

#[cfg(unix)]
fn sync_dir(dir: &Path) {
    if let Err(error) = File::open(dir).and_then(|d| d.sync_all()) {
        eprintln!("bp-fs: could not sync directory {}: {error}", dir.display());
    }
}

/// NTFS journals the rename.
#[cfg(not(unix))]
fn sync_dir(_dir: &Path) {}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    const ALL_STEPS: [Step; 5] = [
        Step::TempCreated,
        Step::HalfWritten,
        Step::BeforeSync,
        Step::BeforeRename,
        Step::RenameFailed,
    ];

    struct FailAt(Step);

    impl WriteHooks for FailAt {
        fn at(&self, step: Step) -> io::Result<()> {
            if step == self.0 {
                Err(io::Error::other(format!("injected at {step:?}")))
            } else {
                Ok(())
            }
        }
    }

    /// (name, length) of every directory entry.
    type Listing = Vec<(String, u64)>;

    /// Records the directory listing at every step.
    struct Recorder<'a> {
        dir: &'a Path,
        seen: RefCell<Vec<(Step, Listing)>>,
    }

    impl WriteHooks for Recorder<'_> {
        fn at(&self, step: Step) -> io::Result<()> {
            let listing = sized_entries(self.dir);
            self.seen.borrow_mut().push((step, listing));
            Ok(())
        }
    }

    fn entries(dir: &Path) -> Vec<String> {
        sized_entries(dir)
            .into_iter()
            .map(|(name, _)| name)
            .collect()
    }

    fn sized_entries(dir: &Path) -> Listing {
        let mut out: Listing = fs::read_dir(dir)
            .unwrap()
            .map(|entry| {
                let entry = entry.unwrap();
                let len = fs::symlink_metadata(entry.path()).unwrap().len();
                (entry.file_name().to_string_lossy().into_owned(), len)
            })
            .collect();
        out.sort();
        out
    }

    fn opts<'a>(hooks: &'a dyn WriteHooks) -> WriteOptions<'a> {
        WriteOptions {
            max_bytes: MAX_FILE_BYTES,
            hooks,
        }
    }

    #[test]
    fn failure_at_every_step_keeps_the_original_and_leaves_no_temp() {
        for step in ALL_STEPS {
            let dir = tempfile::tempdir().unwrap();
            let target = dir.path().join("doc.bp");
            fs::write(&target, b"original").unwrap();

            let error = write_atomic_with(
                &target,
                b"new content, longer than before",
                &opts(&FailAt(step)),
            )
            .expect_err("injected failure must be returned");

            assert_eq!(error.code, FsErrorCode::Io, "{step:?}");
            assert!(error.detail.unwrap().contains("injected"), "{step:?}");
            assert_eq!(fs::read(&target).unwrap(), b"original", "{step:?}");
            assert_eq!(entries(dir.path()), ["doc.bp"], "{step:?}");
        }
    }

    #[test]
    fn failure_at_every_step_without_a_target_leaves_the_directory_empty() {
        for step in ALL_STEPS {
            let dir = tempfile::tempdir().unwrap();
            let target = dir.path().join("new.bp");

            write_atomic_with(&target, b"content", &opts(&FailAt(step)))
                .expect_err("injected failure");

            assert!(
                entries(dir.path()).is_empty(),
                "{step:?}: {:?}",
                entries(dir.path())
            );
        }
    }

    #[test]
    fn temp_file_is_hidden_next_to_the_target_and_written_in_halves() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("doc.bp");
        fs::write(&target, b"original").unwrap();
        let recorder = Recorder {
            dir: dir.path(),
            seen: RefCell::new(Vec::new()),
        };

        write_atomic_with(&target, b"0123456789", &opts(&recorder)).unwrap();

        let seen = recorder.seen.into_inner();
        let steps: Vec<Step> = seen.iter().map(|(step, _)| *step).collect();
        assert_eq!(steps, ALL_STEPS);
        let prefix = format!(".~bp-{}-", std::process::id());
        let (_, at_created) = &seen[0];
        assert_eq!(at_created.len(), 2);
        assert!(at_created[0].0.starts_with(&prefix) && at_created[0].0.ends_with(".tmp"));
        assert_eq!(at_created[0].1, 0);
        let (_, at_half) = &seen[1];
        assert_eq!(at_half[0].1, 5, "half the bytes are on disk at HalfWritten");
        assert_eq!(
            at_half[1],
            ("doc.bp".to_owned(), 8),
            "original untouched mid-write"
        );
        assert_eq!(fs::read(&target).unwrap(), b"0123456789");
        assert_eq!(entries(dir.path()), ["doc.bp"]);
    }

    #[test]
    fn success_replaces_or_creates_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("doc.bp");

        write_atomic(&target, b"first").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"first");

        write_atomic(&target, b"second, longer").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"second, longer");

        write_atomic(&target, b"").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"");
        assert_eq!(entries(dir.path()), ["doc.bp"]);
    }

    #[test]
    fn too_large_touches_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("doc.bp");
        fs::write(&target, b"original").unwrap();
        let recorder = Recorder {
            dir: dir.path(),
            seen: RefCell::new(Vec::new()),
        };
        let options = WriteOptions {
            max_bytes: 8,
            hooks: &recorder,
        };

        write_atomic_with(&target, b"12345678", &options).unwrap();
        let error = write_atomic_with(&target, b"123456789", &options).unwrap_err();

        assert_eq!(error.code, FsErrorCode::TooLarge);
        assert_eq!(
            recorder.seen.borrow().len(),
            ALL_STEPS.len(),
            "only the first write ran any step"
        );
        assert_eq!(fs::read(&target).unwrap(), b"12345678");
        assert_eq!(entries(dir.path()), ["doc.bp"]);
    }

    #[test]
    fn a_directory_target_fails_without_a_temp() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("folder.bp");
        fs::create_dir(&target).unwrap();

        let error = write_atomic(&target, b"content").unwrap_err();

        assert_eq!(error.code, FsErrorCode::Io);
        assert!(error.detail.unwrap().contains("not a regular file"));
        assert_eq!(entries(dir.path()), ["folder.bp"]);
        assert!(entries(&target).is_empty());
    }

    #[test]
    fn a_missing_parent_directory_is_not_found() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("missing").join("doc.bp");

        let error = write_atomic(&target, b"content").unwrap_err();

        assert_eq!(error.code, FsErrorCode::NotFound);
        assert!(entries(dir.path()).is_empty());
    }

    #[test]
    fn create_temp_skips_an_existing_name_without_overwriting_it() {
        let dir = tempfile::tempdir().unwrap();
        let taken = dir.path().join(temp_name(0));
        fs::write(&taken, b"keep me").unwrap();
        let counter = AtomicU64::new(0);

        let (_file, path) = create_temp(dir.path(), &counter).unwrap();

        assert_eq!(path, dir.path().join(temp_name(1)));
        assert_eq!(fs::read(&taken).unwrap(), b"keep me");
    }

    #[test]
    fn create_temp_gives_up_after_sixteen_attempts() {
        let dir = tempfile::tempdir().unwrap();
        for n in 0..u64::from(TEMP_ATTEMPTS) {
            fs::write(dir.path().join(temp_name(n)), b"taken").unwrap();
        }
        let counter = AtomicU64::new(0);

        let error = create_temp(dir.path(), &counter).unwrap_err();

        assert_eq!(error.kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(counter.load(Ordering::Relaxed), u64::from(TEMP_ATTEMPTS));
        assert_eq!(entries(dir.path()).len(), TEMP_ATTEMPTS as usize);
    }

    #[test]
    fn parent_dir_of_a_bare_name_is_the_current_directory() {
        assert_eq!(parent_dir(Path::new("doc.bp")), Path::new("."));
        assert_eq!(parent_dir(Path::new("a/doc.bp")), Path::new("a"));
    }

    #[cfg(unix)]
    #[test]
    fn permission_bits_are_preserved() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("doc.bp");
        fs::write(&target, b"original").unwrap();
        fs::set_permissions(&target, fs::Permissions::from_mode(0o640)).unwrap();

        write_atomic(&target, b"new").unwrap();

        let mode = fs::metadata(&target).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o640);
    }

    #[cfg(unix)]
    #[test]
    fn a_symlinked_target_keeps_its_link() {
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("real.bp");
        let link = dir.path().join("link.bp");
        fs::write(&real, b"original").unwrap();
        std::os::unix::fs::symlink(&real, &link).unwrap();

        write_atomic(&link, b"through the link").unwrap();

        assert!(fs::symlink_metadata(&link)
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(fs::read(&real).unwrap(), b"through the link");
        assert_eq!(entries(dir.path()), ["link.bp", "real.bp"]);
    }

    #[cfg(unix)]
    #[test]
    fn a_read_only_directory_is_permission_denied() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let locked = dir.path().join("locked");
        fs::create_dir(&locked).unwrap();
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o555)).unwrap();
        // Root ignores directory permissions; skip when the probe can write.
        let probe = locked.join("probe");
        if fs::write(&probe, b"").is_ok() {
            fs::remove_file(&probe).unwrap();
            eprintln!("skipped: running as root, directory permissions are not enforced");
            return;
        }

        let error = write_atomic(&locked.join("doc.bp"), b"content").unwrap_err();

        assert_eq!(error.code, FsErrorCode::PermissionDenied);
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(entries(&locked).is_empty());
    }
}
