//! `RecoveryStore` on real temp directories (ADR 0021 9b.9). Locks are per open file, so a second
//! store on the same folder stands in for another process.

use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use bp_fs::{
    FsErrorCode, RecoveryClaim, RecoveryStore, RecoveryWrite, SettleAction, MAX_FILE_BYTES,
};

const MAIN: &str = "main";

struct Folder {
    _root: tempfile::TempDir,
    dir: PathBuf,
}

impl Folder {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("app").join("recovery");
        Self { _root: root, dir }
    }

    fn store(&self) -> RecoveryStore {
        RecoveryStore::new(self.dir.clone())
    }

    /// Writes a copy and ends its owner, as a crash would.
    fn orphan(&self, saved_at: u64, name: Option<&str>, bytes: &[u8]) {
        write(&self.store(), saved_at, name, bytes);
    }

    fn names(&self) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(&self.dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    /// The one file with this extension.
    fn file(&self, extension: &str) -> PathBuf {
        let mut found = self
            .names()
            .into_iter()
            .filter(|name| name.ends_with(&format!(".{extension}")));
        let name = found.next().expect("no such file");
        assert_eq!(found.next(), None);
        self.dir.join(name)
    }
}

fn write(store: &RecoveryStore, saved_at: u64, name: Option<&str>, bytes: &[u8]) {
    let request = RecoveryWrite {
        saved_at,
        name: name.map(str::to_owned),
        bytes,
    };
    store.write(MAIN, &request).unwrap();
}

fn claim(store: &RecoveryStore) -> Option<RecoveryClaim> {
    store.claim(MAIN).unwrap()
}

fn set_modified(path: &Path, time: SystemTime) {
    File::options()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(time)
        .unwrap();
}

fn millis(path: &Path) -> u64 {
    let modified = fs::metadata(path).unwrap().modified().unwrap();
    u64::try_from(modified.duration_since(UNIX_EPOCH).unwrap().as_millis()).unwrap()
}

#[test]
fn another_store_claims_what_was_written() {
    let folder = Folder::new();
    let first = folder.store();
    write(&first, 1, Some("Old.bp"), b"old");
    write(&first, 2, Some("Landing é.bp"), b"newer bytes"); // replaces
    drop(first);
    let second = folder.store();

    let claimed = claim(&second).unwrap();

    assert_eq!(
        claimed,
        RecoveryClaim {
            name: Some("Landing é.bp".to_owned()),
            saved_at: 2,
            byte_length: 11,
        }
    );
    assert_eq!(second.claimed_read(MAIN).unwrap(), b"newer bytes");
    assert_eq!(folder.names().len(), 3);
}

#[cfg(unix)]
#[test]
fn the_folder_is_private() {
    use std::os::unix::fs::PermissionsExt;
    let folder = Folder::new();
    folder.orphan(1, None, b"a");

    let mode = fs::metadata(&folder.dir).unwrap().permissions().mode();

    assert_eq!(mode & 0o777, 0o700);
}

#[test]
fn no_folder_means_no_copy_and_claiming_creates_none() {
    let folder = Folder::new();
    assert_eq!(claim(&folder.store()), None);
    assert!(!folder.dir.exists());
}

#[test]
fn a_store_never_claims_its_own_copy_and_an_owned_copy_is_skipped() {
    let folder = Folder::new();
    let owner = folder.store();
    write(&owner, 1, None, b"a");
    let other = folder.store();

    assert_eq!(claim(&owner), None);
    assert_eq!(owner.claim("second window").unwrap(), None);
    assert_eq!(claim(&other), None);

    drop(owner);
    assert_eq!(claim(&other).unwrap().saved_at, 1);
}

#[test]
fn only_one_of_two_claimers_gets_a_copy() {
    let folder = Folder::new();
    folder.orphan(1, None, b"a");
    let (first, second) = (folder.store(), folder.store());

    assert!(claim(&first).is_some());
    assert_eq!(claim(&second), None);
    assert_eq!(first.claim("second window").unwrap(), None);
}

#[test]
fn the_newest_copy_comes_first() {
    let folder = Folder::new();
    let stores: Vec<_> = (0..3).map(|_| folder.store()).collect();
    for (store, saved_at) in stores.iter().zip([20, 30, 10]) {
        write(store, saved_at, None, b"a");
    }
    drop(stores);
    let claimers: Vec<_> = (0..3).map(|_| folder.store()).collect();

    let order: Vec<u64> = claimers
        .iter()
        .map(|c| claim(c).unwrap().saved_at)
        .collect();

    assert_eq!(order, [30, 20, 10]);
}

#[test]
fn claiming_again_releases_the_unsettled_claim() {
    let folder = Folder::new();
    folder.orphan(1, None, b"a");
    let store = folder.store();

    assert!(claim(&store).is_some());
    assert!(claim(&store).is_some());
}

#[test]
fn adopt_makes_the_copy_its_own() {
    let folder = Folder::new();
    folder.orphan(1, Some("A.bp"), b"a");
    let store = folder.store();
    claim(&store).unwrap();
    let copy = folder.file("bp");

    store.settle(MAIN, SettleAction::Adopt).unwrap();
    assert_eq!(claim(&folder.store()), None);
    write(&store, 2, Some("A.bp"), b"changed");
    assert_eq!(folder.file("bp"), copy);
    assert_eq!(fs::read(&copy).unwrap(), b"changed");

    store.clear(MAIN).unwrap();
    assert_eq!(
        folder.names().len(),
        1,
        "only the lock: {:?}",
        folder.names()
    );
    write(&store, 3, None, b"again");
    assert_eq!(folder.file("bp"), copy);
}

#[test]
fn adopt_releases_the_previous_own_copy_and_keeps_its_files() {
    let folder = Folder::new();
    folder.orphan(1, None, b"orphan");
    let store = folder.store();
    write(&store, 2, None, b"own");
    assert_eq!(claim(&store).unwrap().saved_at, 1);

    store.settle(MAIN, SettleAction::Adopt).unwrap();

    assert_eq!(claim(&folder.store()).unwrap().saved_at, 2);
}

#[test]
fn release_keeps_the_files_and_frees_the_lock() {
    let folder = Folder::new();
    folder.orphan(1, None, b"a");
    let store = folder.store();
    claim(&store).unwrap();

    store.settle(MAIN, SettleAction::Release).unwrap();

    assert_eq!(folder.names().len(), 3);
    assert!(claim(&folder.store()).is_some());
}

#[test]
fn remove_deletes_all_three_files() {
    let folder = Folder::new();
    folder.orphan(1, None, b"a");
    let store = folder.store();
    claim(&store).unwrap();

    store.settle(MAIN, SettleAction::Remove).unwrap();

    assert_eq!(folder.names(), Vec::<String>::new());
}

#[test]
fn reading_and_settling_need_a_claim() {
    let folder = Folder::new();
    let store = folder.store();
    write(&store, 1, None, b"own");

    assert_eq!(
        store.claimed_read(MAIN).unwrap_err().code,
        FsErrorCode::NotFound
    );
    for action in [
        SettleAction::Adopt,
        SettleAction::Release,
        SettleAction::Remove,
    ] {
        assert_eq!(
            store.settle(MAIN, action).unwrap_err().code,
            FsErrorCode::NotFound
        );
    }
}

#[test]
fn clear_before_anything_was_written_does_nothing() {
    let folder = Folder::new();
    folder.store().clear(MAIN).unwrap();
    assert!(!folder.dir.exists());
}

#[test]
fn a_forgotten_window_can_claim_the_copy_of_the_page_before() {
    let folder = Folder::new();
    let store = folder.store();
    write(&store, 1, Some("A.bp"), b"a");

    store.forget_window(MAIN); // the page was reloaded

    assert_eq!(claim(&store).unwrap().name.as_deref(), Some("A.bp"));
    assert_eq!(store.claimed_read(MAIN).unwrap(), b"a");
}

#[test]
fn a_bad_meta_never_loses_a_copy() {
    fn check(what: &str, damage: impl FnOnce(&Path, &Path)) {
        let folder = Folder::new();
        folder.orphan(1, Some("A.bp"), b"a");
        let (bp, meta) = (folder.file("bp"), folder.file("meta"));
        damage(&bp, &meta);

        let claimed = claim(&folder.store()).expect(what);

        assert_eq!(claimed.name, None, "{what}");
        assert_eq!(claimed.saved_at, millis(&bp), "{what}");
        assert_eq!(claimed.byte_length, 1, "{what}");
        assert!(bp.exists(), "{what}");
    }
    check("missing", |_, meta| fs::remove_file(meta).unwrap());
    check("oversized", |_, meta| {
        fs::write(meta, format!("bp-recovery 1\n1\n{}\n", "a".repeat(5000))).unwrap();
    });
    check("malformed", |_, meta| fs::write(meta, "nonsense").unwrap());
    check("not UTF-8", |_, meta| {
        fs::write(meta, [0xff, 0xfe]).unwrap()
    });
    check("older than the copy", |bp, meta| {
        let modified = fs::metadata(bp).unwrap().modified().unwrap();
        set_modified(meta, modified - Duration::from_secs(10));
    });
    check("a directory", |_, meta| {
        fs::remove_file(meta).unwrap();
        fs::create_dir(meta).unwrap();
    });
}

#[test]
fn a_copy_over_the_limit_is_deleted_and_skipped() {
    let folder = Folder::new();
    folder.orphan(1, None, b"small");
    let big = folder.dir.join("abc.bp");
    File::create(&big)
        .unwrap()
        .set_len(MAX_FILE_BYTES + 1) // sparse
        .unwrap();
    set_modified(&big, SystemTime::now() + Duration::from_secs(60));

    let claimed = claim(&folder.store()).unwrap();

    assert_eq!(claimed.saved_at, 1);
    assert!(!big.exists());
    assert!(!folder.dir.join("abc.lock").exists());
}

#[test]
fn stray_lock_and_meta_files_are_deleted_unless_owned() {
    let folder = Folder::new();
    let owner = folder.store();
    write(&owner, 1, None, b"a");
    owner.clear(MAIN).unwrap(); // owned, without a `.bp`
    let owned = folder.file("lock");
    fs::write(folder.dir.join("aa.lock"), "").unwrap();
    fs::write(folder.dir.join("bb.meta"), "x").unwrap();

    assert_eq!(claim(&folder.store()), None);

    assert_eq!(folder.file("lock"), owned);
    assert_eq!(folder.names().len(), 1);
}

#[test]
fn other_files_are_ignored() {
    let folder = Folder::new();
    fs::create_dir_all(folder.dir.join("dd.bp")).unwrap();
    for name in ["notes.txt", "A.bp", "g.lock", "a.bp.bak"] {
        fs::write(folder.dir.join(name), "x").unwrap();
    }
    fs::write(folder.dir.join("dd.meta"), "x").unwrap();

    assert_eq!(claim(&folder.store()), None);

    assert_eq!(
        folder.names(),
        [
            "A.bp",
            "a.bp.bak",
            "dd.bp",
            "dd.meta",
            "g.lock",
            "notes.txt"
        ]
    );
}

#[cfg(unix)]
#[test]
fn links_are_not_followed() {
    use std::os::unix::fs::symlink;
    let folder = Folder::new();
    fs::create_dir_all(&folder.dir).unwrap();
    let outside = folder.dir.parent().unwrap().join("outside");
    fs::write(&outside, "keep").unwrap();
    symlink(&outside, folder.dir.join("aa.bp")).unwrap();
    symlink(&outside, folder.dir.join("bb.lock")).unwrap();
    symlink(&outside, folder.dir.join("cc.meta")).unwrap();

    assert_eq!(claim(&folder.store()), None);

    assert_eq!(folder.names(), ["aa.bp", "bb.lock", "cc.meta"]);
    assert_eq!(fs::read(&outside).unwrap(), b"keep");
}

#[cfg(unix)]
#[test]
fn a_write_never_goes_through_a_planted_link() {
    let folder = Folder::new();
    let store = folder.store();
    write(&store, 1, None, b"a");
    let outside = folder.dir.parent().unwrap().join("outside");
    fs::write(&outside, "keep").unwrap();
    let meta = folder.file("meta");
    fs::remove_file(&meta).unwrap();
    std::os::unix::fs::symlink(&outside, &meta).unwrap();
    let request = RecoveryWrite {
        saved_at: 2,
        name: None,
        bytes: b"b",
    };

    let error = store.write(MAIN, &request).unwrap_err();

    assert_eq!(error.code, FsErrorCode::Io);
    assert_eq!(fs::read(&outside).unwrap(), b"keep");
}

#[test]
fn a_write_after_the_folder_was_emptied_is_still_owned() {
    let folder = Folder::new();
    let store = folder.store();
    write(&store, 1, None, b"a");
    fs::remove_dir_all(&folder.dir).unwrap();

    write(&store, 2, None, b"b");

    assert_eq!(claim(&folder.store()), None);
}

#[test]
fn temp_files_older_than_an_hour_are_deleted() {
    let folder = Folder::new();
    fs::create_dir_all(&folder.dir).unwrap();
    let old = folder.dir.join(".~bp-1-1.tmp");
    let new = folder.dir.join(".~bp-1-2.tmp");
    fs::write(&old, "x").unwrap();
    fs::write(&new, "x").unwrap();
    set_modified(&old, SystemTime::now() - Duration::from_secs(3700));
    set_modified(&new, SystemTime::now() - Duration::from_secs(3500));

    assert_eq!(claim(&folder.store()), None);

    assert_eq!(folder.names(), [".~bp-1-2.tmp"]);
}

#[test]
fn a_disabled_store_is_io_for_every_call() {
    let store = RecoveryStore::disabled();
    let request = RecoveryWrite {
        saved_at: 1,
        name: None,
        bytes: b"a",
    };
    let errors = [
        store.claim(MAIN).map(drop),
        store.claimed_read(MAIN).map(drop),
        store.settle(MAIN, SettleAction::Release),
        store.write(MAIN, &request),
        store.clear(MAIN),
    ];
    for error in errors {
        assert_eq!(error.unwrap_err().code, FsErrorCode::Io);
    }
}
