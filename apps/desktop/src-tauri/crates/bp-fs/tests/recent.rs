//! `RecentStore` on real temp directories (ADR 0022 §8). Grants come only from `FsService`'s
//! dialogs, with the dialog layer stubbed, as the app makes them: the store has no public way to
//! record a path that isn't a grant.

use std::cell::RefCell;
use std::collections::VecDeque;
use std::fs;
use std::path::{Path, PathBuf};

use bp_fs::{
    DialogProvider, FileType, FsErrorCode, FsService, GrantedFile, Grants, RecentEntry,
    RecentStore, RECENT_LIMIT,
};

/// Answers Open dialogs from a queue.
#[derive(Default)]
struct StubDialogs {
    answers: RefCell<VecDeque<PathBuf>>,
}

impl DialogProvider for StubDialogs {
    fn pick_open(&self, _accept: &[FileType]) -> Option<PathBuf> {
        self.answers.borrow_mut().pop_front()
    }

    fn pick_save(&self, _suggested_name: &str, _accept: &[FileType]) -> Option<PathBuf> {
        None
    }
}

fn bp() -> Vec<FileType> {
    vec![FileType {
        description: "Blank Page document".into(),
        extensions: vec!["bp".into()],
    }]
}

struct Setup {
    root: tempfile::TempDir,
    grants: Grants,
    dialogs: StubDialogs,
}

impl Setup {
    fn new() -> Self {
        Self {
            root: tempfile::tempdir().unwrap(),
            grants: Grants::new(),
            dialogs: StubDialogs::default(),
        }
    }

    /// The store file, in a folder that doesn't exist yet.
    fn file(&self) -> PathBuf {
        self.root.path().join("app").join("recent.txt")
    }

    fn store(&self) -> RecentStore {
        RecentStore::new(self.file())
    }

    /// A document with `bytes`, in the documents folder.
    fn doc(&self, name: &str, bytes: &[u8]) -> PathBuf {
        let dir = self.root.path().join("docs");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(name);
        fs::write(&path, bytes).unwrap();
        path
    }

    fn service(&self) -> FsService<'_> {
        FsService {
            grants: &self.grants,
            dialogs: &self.dialogs,
        }
    }

    /// Picks `path` in the Open dialog, accepting `accept`, and returns the grant.
    fn pick_with(&self, path: &Path, accept: &[FileType]) -> GrantedFile {
        self.dialogs
            .answers
            .borrow_mut()
            .push_back(path.to_path_buf());
        self.service().open_dialog(accept).unwrap()
    }

    fn pick(&self, path: &Path) -> GrantedFile {
        self.pick_with(path, &bp())
    }

    /// Picks `path` and records it.
    fn add(&self, store: &RecentStore, path: &Path) -> Vec<RecentEntry> {
        store.add(&self.grants, self.pick(path).id).unwrap()
    }
}

fn paths(entries: &[RecentEntry]) -> Vec<PathBuf> {
    entries.iter().map(|entry| entry.path.clone()).collect()
}

#[test]
fn a_new_store_is_empty_and_creates_nothing() {
    let setup = Setup::new();
    let store = setup.store();

    assert_eq!(store.list().unwrap(), vec![]);
    assert!(!setup.file().parent().unwrap().exists());
}

#[test]
fn a_picked_file_is_listed_with_its_name_and_folder() {
    let setup = Setup::new();
    let store = setup.store();
    let path = setup.doc("Landing.bp", b"x");

    let list = setup.add(&store, &path);

    assert_eq!(list.len(), 1);
    assert_eq!(list[0].path, path);
    assert_eq!(list[0].name(), "Landing.bp");
    assert_eq!(list[0].location(), path.parent().unwrap().to_string_lossy());
    assert_eq!(list[0].extensions, ["bp"]);
    assert_eq!(store.list().unwrap(), list);
}

#[test]
fn the_list_survives_a_restart() {
    let setup = Setup::new();
    let a = setup.doc("A.bp", b"a");
    let b = setup.doc("B.bp", b"b");
    let written = {
        let store = setup.store();
        setup.add(&store, &a);
        setup.add(&store, &b)
    };

    assert_eq!(setup.store().list().unwrap(), written);
    assert_eq!(paths(&written), [b, a]);
}

#[test]
fn the_same_file_again_moves_to_the_top_and_keeps_its_id() {
    let setup = Setup::new();
    let store = setup.store();
    let a = setup.doc("A.bp", b"a");
    let b = setup.doc("B.bp", b"b");
    let first = setup.add(&store, &a);
    setup.add(&store, &b);

    let list = setup.add(&store, &a);

    assert_eq!(paths(&list), [a, b]);
    assert_eq!(list[0].id, first[0].id);
    assert!(list[0].opened_at > list[1].opened_at);
}

#[cfg(unix)]
#[test]
fn the_same_file_through_a_link_is_one_entry_with_the_newer_path() {
    let setup = Setup::new();
    let store = setup.store();
    let real = setup.doc("Real.bp", b"x");
    let link = real.with_file_name("Link.bp");
    std::os::unix::fs::symlink(&real, &link).unwrap();
    let first = setup.add(&store, &real);

    let list = setup.add(&store, &link);

    assert_eq!(paths(&list), [link]);
    assert_eq!(list[0].id, first[0].id);
}

#[test]
fn the_eleventh_file_drops_the_oldest() {
    let setup = Setup::new();
    let store = setup.store();
    let docs: Vec<PathBuf> = (0..=RECENT_LIMIT)
        .map(|n| setup.doc(&format!("{n}.bp"), b"x"))
        .collect();
    for doc in &docs {
        setup.add(&store, doc);
    }

    let list = store.list().unwrap();

    assert_eq!(list.len(), RECENT_LIMIT);
    assert_eq!(list[0].path, docs[RECENT_LIMIT]);
    assert!(!paths(&list).contains(&docs[0]));
}

#[test]
fn an_unknown_grant_is_not_granted() {
    let setup = Setup::new();

    let error = setup.store().add(&setup.grants, 99).unwrap_err();

    assert_eq!(error.code, FsErrorCode::NotGranted);
}

#[test]
fn a_grant_without_a_valid_extension_is_unsupported() {
    let setup = Setup::new();
    let store = setup.store();
    let path = setup.doc("A.bp", b"x");
    for accept in [
        vec![],
        vec![FileType {
            description: "Odd".into(),
            extensions: vec!["b,p".into()],
        }],
        vec![FileType {
            description: "Odd".into(),
            extensions: vec!["bp\tx".into()],
        }],
    ] {
        let grant = setup.pick_with(&path, &accept);
        let error = store.add(&setup.grants, grant.id).unwrap_err();
        assert_eq!(error.code, FsErrorCode::Unsupported);
    }
    assert!(!setup.file().exists());
}

#[cfg(unix)]
#[test]
fn a_path_with_a_control_character_or_not_unicode_is_unsupported() {
    use std::os::unix::ffi::OsStrExt;

    let setup = Setup::new();
    let store = setup.store();
    let newline = setup.doc("a\nb.bp", b"x");
    let not_unicode = setup
        .root
        .path()
        .join(std::ffi::OsStr::from_bytes(b"\xff.bp"));
    fs::write(&not_unicode, b"x").unwrap();

    for path in [&newline, &not_unicode] {
        let error = store.add(&setup.grants, setup.pick(path).id).unwrap_err();
        assert_eq!(error.code, FsErrorCode::Unsupported, "{path:?}");
    }
    assert!(!setup.file().exists());
}

/// #205: an unstorable file next to stored ones leaves the list as it was, and the caller gets an
/// error rather than a list whose first entry is another file.
#[cfg(unix)]
#[test]
fn an_unstorable_file_is_an_error_and_leaves_the_list() {
    let setup = Setup::new();
    let store = setup.store();
    let stored = setup.add(&store, &setup.doc("A.bp", b"a"));
    let newline = setup.doc("b\nc.bp", b"x");

    let error = store
        .add(&setup.grants, setup.pick(&newline).id)
        .unwrap_err();

    assert_eq!(error.code, FsErrorCode::Unsupported);
    assert_eq!(store.list().unwrap(), stored);
}

#[test]
fn open_grants_the_file_again_and_fs_reads_and_writes_it() {
    let setup = Setup::new();
    let path = setup.doc("A.bp", b"before");
    let id = setup.add(&setup.store(), &path)[0].id.clone();
    // A new session: no grant from before is left.
    let session = Setup {
        root: setup.root,
        grants: Grants::new(),
        dialogs: StubDialogs::default(),
    };

    let granted = session.store().open(&session.grants, &id).unwrap();

    assert_eq!(granted.name, "A.bp");
    assert_eq!(granted.path, path);
    assert_eq!(session.grants.get(granted.id).unwrap().extensions, ["bp"]);
    assert_eq!(session.service().read(granted.id).unwrap(), b"before");
    session.service().write(granted.id, b"after").unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"after");
}

#[test]
fn open_refuses_unknown_and_malformed_ids() {
    let setup = Setup::new();
    let store = setup.store();
    setup.add(&store, &setup.doc("A.bp", b"x"));

    for id in ["", "ffff", "AB", "a/b", "../recent", &"a".repeat(65), "a\0"] {
        let error = store.open(&setup.grants, id).unwrap_err();
        assert_eq!(error.code, FsErrorCode::NotFound, "{id:?}");
    }
}

#[test]
fn a_vanished_file_or_a_folder_is_not_found_before_any_grant() {
    let setup = Setup::new();
    let store = setup.store();
    let gone = setup.doc("Gone.bp", b"x");
    let folder = setup.doc("Folder.bp", b"x");
    let gone_id = setup.add(&store, &gone)[0].id.clone();
    let folder_id = setup.add(&store, &folder)[0].id.clone();
    fs::remove_file(&gone).unwrap();
    fs::remove_file(&folder).unwrap();
    fs::create_dir(&folder).unwrap();
    let grants = Grants::new();

    for id in [gone_id, folder_id] {
        let error = store.open(&grants, &id).unwrap_err();
        assert_eq!(error.code, FsErrorCode::NotFound);
    }
    assert_eq!(grants.get(1), None);
}

/// ADR 0013 §2: a path swapped for a link to another type of file since it was picked.
#[cfg(unix)]
#[test]
fn a_path_that_became_a_link_to_another_type_of_file_is_refused() {
    let setup = Setup::new();
    let store = setup.store();
    let path = setup.doc("A.bp", b"x");
    let id = setup.add(&store, &path)[0].id.clone();
    let victim = setup.doc(".bashrc", b"keep me");
    fs::remove_file(&path).unwrap();
    std::os::unix::fs::symlink(&victim, &path).unwrap();

    let error = store.open(&setup.grants, &id).unwrap_err();

    assert_eq!(error.code, FsErrorCode::PermissionDenied);
    assert_eq!(fs::read(&victim).unwrap(), b"keep me");
}

#[cfg(unix)]
#[test]
fn a_link_to_an_accepted_file_opens() {
    let setup = Setup::new();
    let store = setup.store();
    let real = setup.doc("Real.bp", b"real");
    let link = real.with_file_name("Link.bp");
    std::os::unix::fs::symlink(&real, &link).unwrap();
    let id = setup.add(&store, &link)[0].id.clone();

    let granted = store.open(&setup.grants, &id).unwrap();

    assert_eq!(setup.service().read(granted.id).unwrap(), b"real");
}

/// The grant `open` makes carries the stored extensions, so `fs_write` still refuses a link
/// planted after the open.
#[cfg(unix)]
#[test]
fn a_write_through_a_reopened_grant_keeps_the_symlink_check() {
    let setup = Setup::new();
    let store = setup.store();
    let path = setup.doc("A.bp", b"x");
    let id = setup.add(&store, &path)[0].id.clone();
    let granted = store.open(&setup.grants, &id).unwrap();
    let victim = setup.doc(".bashrc", b"keep me");
    fs::remove_file(&path).unwrap();
    std::os::unix::fs::symlink(&victim, &path).unwrap();

    let error = setup.service().write(granted.id, b"evil").unwrap_err();

    assert_eq!(error.code, FsErrorCode::PermissionDenied);
    assert_eq!(fs::read(&victim).unwrap(), b"keep me");
}

#[test]
fn remove_and_clear() {
    let setup = Setup::new();
    let store = setup.store();
    let a = setup.doc("A.bp", b"a");
    let b = setup.doc("B.bp", b"b");
    setup.add(&store, &a);
    let list = setup.add(&store, &b);

    assert_eq!(
        paths(&store.remove(&list[0].id).unwrap()),
        std::slice::from_ref(&a)
    );
    assert_eq!(paths(&store.remove("ffff").unwrap()), [a]); // unknown: unchanged
    assert_eq!(
        store.remove("NOT-VALID").unwrap_err().code,
        FsErrorCode::NotFound
    );
    store.clear().unwrap();
    assert_eq!(store.list().unwrap(), vec![]);
    assert_eq!(setup.store().list().unwrap(), vec![]);
    let text = fs::read_to_string(setup.file()).unwrap();
    assert_eq!(text, "bp-recent 1\n");
}

#[test]
fn two_instances_see_each_others_changes() {
    let setup = Setup::new();
    let first = setup.store();
    let second = setup.store();
    let a = setup.doc("A.bp", b"a");
    let b = setup.doc("B.bp", b"b");

    setup.add(&first, &a);
    let list = setup.add(&second, &b);

    assert_eq!(paths(&list), [b.clone(), a.clone()]);
    assert_eq!(paths(&first.list().unwrap()), [b, a]);
}

#[test]
fn a_damaged_file_is_an_empty_list_and_is_rewritten_on_the_next_change() {
    let setup = Setup::new();
    let store = setup.store();
    fs::create_dir_all(setup.file().parent().unwrap()).unwrap();
    for damage in [
        &b"bp-recent 2\n"[..],
        b"\xff\xfe",
        b"bp-recent 1\nab\t5\tbp\t%00\n",
        &[b'x'; 70 * 1024],
    ] {
        fs::write(setup.file(), damage).unwrap();
        assert_eq!(
            store.list().unwrap(),
            vec![],
            "{:?}",
            &damage[..12.min(damage.len())]
        );
    }

    let list = setup.add(&store, &setup.doc("A.bp", b"x"));

    assert_eq!(list.len(), 1);
    assert!(fs::read_to_string(setup.file())
        .unwrap()
        .starts_with("bp-recent 1\n"));
}

#[cfg(unix)]
#[test]
fn a_store_file_that_is_a_link_is_never_read_or_written_through() {
    let setup = Setup::new();
    let store = setup.store();
    let elsewhere = setup.doc("elsewhere.txt", b"bp-recent 1\n");
    fs::create_dir_all(setup.file().parent().unwrap()).unwrap();
    std::os::unix::fs::symlink(&elsewhere, setup.file()).unwrap();
    let grant = setup.pick(&setup.doc("A.bp", b"x"));

    assert_eq!(store.list().unwrap(), vec![]);
    assert_eq!(
        store.add(&setup.grants, grant.id).unwrap_err().code,
        FsErrorCode::Io
    );
    assert_eq!(fs::read(&elsewhere).unwrap(), b"bp-recent 1\n");
}

#[cfg(unix)]
#[test]
fn the_folder_is_private() {
    use std::os::unix::fs::PermissionsExt;

    let setup = Setup::new();
    setup.add(&setup.store(), &setup.doc("A.bp", b"x"));

    let mode = fs::metadata(setup.file().parent().unwrap())
        .unwrap()
        .permissions()
        .mode();
    assert_eq!(mode & 0o777, 0o700);
}

#[test]
fn a_disabled_store_lists_nothing_and_fails_changes() {
    let setup = Setup::new();
    let store = RecentStore::disabled();
    let grant = setup.pick(&setup.doc("A.bp", b"x"));

    assert_eq!(store.list().unwrap(), vec![]);
    assert_eq!(
        store.add(&setup.grants, grant.id).unwrap_err().code,
        FsErrorCode::Io
    );
    assert_eq!(store.remove("ab").unwrap_err().code, FsErrorCode::Io);
    assert_eq!(store.clear().unwrap_err().code, FsErrorCode::Io);
    assert_eq!(
        store.open(&setup.grants, "ab").unwrap_err().code,
        FsErrorCode::NotFound
    );
}
