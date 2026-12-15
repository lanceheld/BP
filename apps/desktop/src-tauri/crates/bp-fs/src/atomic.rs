//! Atomic write: temp file in the target's directory, fsync, rename (ADR 0013 §2).

use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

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
    /// Extensions (no dot) the real target must have when `target` resolves to another
    /// path, i.e. is a symlink. Empty: no check.
    pub accept: &'a [String],
}

/// Windows rename retry backoff (ADR 0013 §2).
const RENAME_BACKOFF_MS: [u64; 5] = [20, 40, 80, 160, 320];

/// Replaces `target` with `bytes` so that, after any failure, `target` is either untouched
/// or fully replaced, and no temp file is left behind.
///
/// A symlinked `target` is written through, so the link survives. A read-only target gives
/// `permission_denied` before anything is created.
pub fn write_atomic(target: &Path, bytes: &[u8]) -> Result<(), FsError> {
    write_atomic_with(
        target,
        bytes,
        &WriteOptions {
            max_bytes: MAX_FILE_BYTES,
            hooks: &NoHooks,
            accept: &[],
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
    let (real, existing) = resolve_target(target, opts.accept)?;
    let dir = parent_dir(&real);

    // 3. Temp file in the same directory, created with O_EXCL and, on Unix, never more
    //    permissive than the original while the content is written.
    let (file, temp) = create_temp(dir, &TEMP_COUNTER, temp_mode(existing.as_ref()))?;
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
            // Only the permission bits: never copy setuid, setgid or sticky.
            use std::os::unix::fs::PermissionsExt;
            let mode = meta.permissions().mode() & 0o777;
            file.set_permissions(fs::Permissions::from_mode(mode))?;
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
///
/// Refuses (`permission_denied`) a read-only target, and a symlink whose real target lacks
/// every `accept` extension: the OS overwrite prompt names the link, so BP must not replace,
/// say, `~/.bashrc` behind a planted `Untitled.bp` link.
fn resolve_target(
    target: &Path,
    accept: &[String],
) -> Result<(PathBuf, Option<fs::Metadata>), FsError> {
    match fs::canonicalize(target) {
        Ok(real) => {
            let meta = fs::metadata(&real)?;
            if !meta.is_file() {
                return Err(FsError::with_detail(
                    FsErrorCode::Io,
                    format!("not a regular file: {}", real.display()),
                ));
            }
            if meta.permissions().readonly() {
                return Err(FsError::with_detail(
                    FsErrorCode::PermissionDenied,
                    "the file is read-only",
                ));
            }
            let is_link = fs::symlink_metadata(target)?.file_type().is_symlink();
            if is_link && !accept.is_empty() && !has_extension(&real, accept) {
                return Err(FsError::with_detail(
                    FsErrorCode::PermissionDenied,
                    "the link points to a file of another type",
                ));
            }
            Ok((real, Some(meta)))
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok((target.to_path_buf(), None)),
        Err(error) => Err(error.into()),
    }
}

/// Whether `path` ends in one of `extensions` (no dot), ignoring ASCII case.
pub(crate) fn has_extension(path: &Path, extensions: &[String]) -> bool {
    let Some(ext) = path.extension().map(|e| e.to_string_lossy()) else {
        return false;
    };
    extensions
        .iter()
        .any(|accepted| accepted.eq_ignore_ascii_case(&ext))
}

/// Unix creation mode for the temp file: the original's permission bits, or 0o666 (minus the
/// umask) for a new file. Ignored on other systems.
fn temp_mode(existing: Option<&fs::Metadata>) -> u32 {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        existing.map_or(0o666, |meta| meta.permissions().mode() & 0o777)
    }
    #[cfg(not(unix))]
    {
        let _ = existing;
        0o666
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

fn create_temp(dir: &Path, counter: &AtomicU64, mode: u32) -> io::Result<(File, PathBuf)> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, mode);
    #[cfg(not(unix))]
    let _ = mode;
    let mut last = None;
    for _ in 0..TEMP_ATTEMPTS {
        let path = dir.join(temp_name(counter.fetch_add(1, Ordering::Relaxed)));
        match options.open(&path) {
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

#[cfg(windows)]
fn rename(from: &Path, to: &Path, hooks: &dyn WriteHooks) -> Result<(), FsError> {
    retry_rename(
        &mut || {
            hooks
                .at(Step::RenameFailed)
                .and_then(|()| fs::rename(from, to))
        },
        &mut std::thread::sleep,
    )
}

/// Windows: antivirus or indexers briefly holding the target fail the rename with
/// access-denied, sharing or lock violations, so retry with backoff. When the retries run
/// out, 32/33 give `in_use` and access-denied gives `permission_denied`. Compiled on every
/// OS so the policy is tested everywhere; only Windows calls it.
#[cfg_attr(not(windows), allow(dead_code))]
fn retry_rename(
    attempt: &mut dyn FnMut() -> io::Result<()>,
    sleep: &mut dyn FnMut(Duration),
) -> Result<(), FsError> {
    use crate::error::{is_transient_lock, rename_exhausted};

    let mut result = attempt();
    for delay in RENAME_BACKOFF_MS {
        match &result {
            Err(error) if is_transient_lock(error.raw_os_error()) => {
                sleep(Duration::from_millis(delay));
                result = attempt();
            }
            _ => break,
        }
    }
    result.map_err(rename_exhausted)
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
            accept: &[],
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
            accept: &[],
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

        let (_file, path) = create_temp(dir.path(), &counter, 0o666).unwrap();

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

        let error = create_temp(dir.path(), &counter, 0o666).unwrap_err();

        assert_eq!(error.kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(counter.load(Ordering::Relaxed), u64::from(TEMP_ATTEMPTS));
        assert_eq!(entries(dir.path()).len(), TEMP_ATTEMPTS as usize);
    }

    #[test]
    fn a_read_only_target_is_permission_denied_before_any_temp() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("doc.bp");
        fs::write(&target, b"original").unwrap();
        let mut perms = fs::metadata(&target).unwrap().permissions();
        perms.set_readonly(true);
        fs::set_permissions(&target, perms.clone()).unwrap();
        let recorder = Recorder {
            dir: dir.path(),
            seen: RefCell::new(Vec::new()),
        };

        // Runs as root too: the check reads the permission bits, not access(2).
        let error = write_atomic_with(&target, b"new", &opts(&recorder)).unwrap_err();

        assert_eq!(error.code, FsErrorCode::PermissionDenied);
        assert!(recorder.seen.borrow().is_empty(), "no step ran");
        assert_eq!(fs::read(&target).unwrap(), b"original");
        assert_eq!(entries(dir.path()), ["doc.bp"]);
        #[allow(clippy::permissions_set_readonly_false)]
        perms.set_readonly(false);
        fs::set_permissions(&target, perms).unwrap();
    }

    #[test]
    fn retry_rename_retries_transient_locks_then_succeeds() {
        let mut failures = 3;
        let mut attempts = 0;
        let mut slept = Vec::new();

        let result = retry_rename(
            &mut || {
                attempts += 1;
                if failures > 0 {
                    failures -= 1;
                    Err(io::Error::from_raw_os_error(32))
                } else {
                    Ok(())
                }
            },
            &mut |d| slept.push(d.as_millis()),
        );

        assert_eq!(result, Ok(()));
        assert_eq!(attempts, 4);
        assert_eq!(slept, [20, 40, 80]);
    }

    #[test]
    fn retry_rename_gives_in_use_or_permission_denied_when_retries_run_out() {
        for (raw, expected) in [
            (32, FsErrorCode::InUse),
            (33, FsErrorCode::InUse),
            (5, FsErrorCode::PermissionDenied),
        ] {
            let mut attempts = 0;
            let mut slept = Vec::new();

            let error = retry_rename(
                &mut || {
                    attempts += 1;
                    Err(io::Error::from_raw_os_error(raw))
                },
                &mut |d| slept.push(d.as_millis()),
            )
            .unwrap_err();

            assert_eq!(error.code, expected, "raw {raw}");
            assert_eq!(attempts, 6, "raw {raw}: first try plus five retries");
            assert_eq!(slept, [20, 40, 80, 160, 320], "raw {raw}");
        }
    }

    #[test]
    fn retry_rename_does_not_retry_other_errors() {
        let mut attempts = 0;

        let error = retry_rename(
            &mut || {
                attempts += 1;
                Err(io::Error::new(io::ErrorKind::NotFound, "gone"))
            },
            &mut |_| panic!("no sleep expected"),
        )
        .unwrap_err();

        assert_eq!(error.code, FsErrorCode::NotFound);
        assert_eq!(attempts, 1);
    }

    #[test]
    fn has_extension_ignores_ascii_case() {
        let bp = ["bp".to_owned()];
        assert!(has_extension(Path::new("/d/a.bp"), &bp));
        assert!(has_extension(Path::new("/d/a.BP"), &bp));
        assert!(!has_extension(Path::new("/d/a.bpx"), &bp));
        assert!(!has_extension(Path::new("/d/a"), &bp));
        assert!(!has_extension(Path::new("/d/a.bp"), &[]));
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
        // Root (CAP_DAC_OVERRIDE) ignores directory permissions, so this case can only run as
        // an ordinary user. GitHub-hosted runners run tests as the non-root `runner` user, so
        // it runs in CI. Locally as root it is skipped with a printed reason (see it with
        // `--nocapture`); set BP_REQUIRE_NONROOT_TESTS=1 to make the skip a failure instead.
        let probe = locked.join("probe");
        if fs::write(&probe, b"").is_ok() {
            fs::remove_file(&probe).unwrap();
            let reason = "running as root: directory permissions are not enforced";
            assert!(
                std::env::var_os("BP_REQUIRE_NONROOT_TESTS").is_none(),
                "a_read_only_directory_is_permission_denied cannot run: {reason}"
            );
            eprintln!("SKIPPED a_read_only_directory_is_permission_denied: {reason}");
            return;
        }

        let error = write_atomic(&locked.join("doc.bp"), b"content").unwrap_err();

        assert_eq!(error.code, FsErrorCode::PermissionDenied);
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(entries(&locked).is_empty());
    }

    /// Checks the temp file's mode at `HalfWritten`, when half the content is on disk.
    #[cfg(unix)]
    struct ModeAtHalf<'a> {
        dir: &'a Path,
        mode: RefCell<Option<u32>>,
    }

    #[cfg(unix)]
    impl WriteHooks for ModeAtHalf<'_> {
        fn at(&self, step: Step) -> io::Result<()> {
            use std::os::unix::fs::PermissionsExt;
            if step == Step::HalfWritten {
                let temp = fs::read_dir(self.dir)?
                    .map(|e| e.unwrap().path())
                    .find(|p| p.to_string_lossy().ends_with(".tmp"))
                    .expect("temp file exists");
                *self.mode.borrow_mut() = Some(fs::metadata(temp)?.permissions().mode() & 0o7777);
            }
            Ok(())
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_temp_file_is_never_more_permissive_than_a_private_original() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("doc.bp");
        fs::write(&target, b"secret").unwrap();
        fs::set_permissions(&target, fs::Permissions::from_mode(0o600)).unwrap();
        let probe = ModeAtHalf {
            dir: dir.path(),
            mode: RefCell::new(None),
        };

        write_atomic_with(&target, b"new secret", &opts(&probe)).unwrap();

        let mode = probe.mode.into_inner().expect("probed at HalfWritten");
        assert_eq!(
            mode & 0o077,
            0,
            "temp mode {mode:o} exposes group/other bits"
        );
        let final_mode = fs::metadata(&target).unwrap().permissions().mode() & 0o7777;
        assert_eq!(final_mode, 0o600);
    }

    #[cfg(unix)]
    #[test]
    fn setuid_setgid_and_sticky_bits_are_not_copied() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("doc.bp");
        fs::write(&target, b"original").unwrap();
        fs::set_permissions(&target, fs::Permissions::from_mode(0o7640)).unwrap();
        let before = fs::metadata(&target).unwrap().permissions().mode() & 0o7777;
        if before & 0o7000 == 0 {
            eprintln!("SKIPPED setuid_setgid_and_sticky_bits_are_not_copied: the file system dropped the special bits");
            return;
        }

        write_atomic(&target, b"new").unwrap();

        let mode = fs::metadata(&target).unwrap().permissions().mode() & 0o7777;
        assert_eq!(mode, 0o640);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_to_a_file_of_another_type_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let victim = dir.path().join("bashrc");
        let link = dir.path().join("Untitled.bp");
        fs::write(&victim, b"export PATH").unwrap();
        std::os::unix::fs::symlink(&victim, &link).unwrap();
        let bp = ["bp".to_owned()];
        let options = WriteOptions {
            max_bytes: MAX_FILE_BYTES,
            hooks: &NoHooks,
            accept: &bp,
        };

        let error = write_atomic_with(&link, b"PK zip bytes", &options).unwrap_err();

        assert_eq!(error.code, FsErrorCode::PermissionDenied);
        assert_eq!(fs::read(&victim).unwrap(), b"export PATH");
        assert_eq!(entries(dir.path()), ["Untitled.bp", "bashrc"]);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_to_an_accepted_file_is_written_through() {
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("Real.BP");
        let link = dir.path().join("Untitled.bp");
        fs::write(&real, b"original").unwrap();
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let bp = ["bp".to_owned()];
        let options = WriteOptions {
            max_bytes: MAX_FILE_BYTES,
            hooks: &NoHooks,
            accept: &bp,
        };

        write_atomic_with(&link, b"new", &options).unwrap();

        assert_eq!(fs::read(&real).unwrap(), b"new");
        assert!(fs::symlink_metadata(&link)
            .unwrap()
            .file_type()
            .is_symlink());
    }
}
