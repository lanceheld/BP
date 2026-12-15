//! FsService on real temp directories with the dialog layer stubbed (ADR 0013 §5).
//!
//! There is no way to write an ungranted path through the public API: `Grants` has no public
//! insert, and `FsService::write` takes only a grant id. `unknown_ids_are_not_granted` covers
//! the runtime side of that.

use std::cell::RefCell;
use std::collections::VecDeque;
use std::fs;
use std::path::{Path, PathBuf};

use bp_fs::{DialogProvider, FileType, FsErrorCode, FsService, Grants};

#[derive(Debug, Clone, PartialEq, Eq)]
enum Call {
    Open(Vec<FileType>),
    Save(String),
}

/// Answers dialogs from a queue (`None` = cancel) and records every call.
#[derive(Default)]
struct StubDialogs {
    answers: RefCell<VecDeque<Option<PathBuf>>>,
    calls: RefCell<Vec<Call>>,
}

impl StubDialogs {
    fn answering(answers: impl IntoIterator<Item = Option<PathBuf>>) -> Self {
        Self {
            answers: RefCell::new(answers.into_iter().collect()),
            calls: RefCell::default(),
        }
    }

    fn next(&self) -> Option<PathBuf> {
        self.answers
            .borrow_mut()
            .pop_front()
            .expect("unexpected dialog")
    }
}

impl DialogProvider for StubDialogs {
    fn pick_open(&self, accept: &[FileType]) -> Option<PathBuf> {
        self.calls.borrow_mut().push(Call::Open(accept.to_vec()));
        self.next()
    }

    fn pick_save(&self, suggested_name: &str, _accept: &[FileType]) -> Option<PathBuf> {
        self.calls
            .borrow_mut()
            .push(Call::Save(suggested_name.to_owned()));
        self.next()
    }
}

fn bp() -> Vec<FileType> {
    vec![FileType {
        description: "Blank Page document".into(),
        extensions: vec!["bp".into()],
    }]
}

fn entries(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

#[test]
fn save_then_open_round_trips_the_bytes() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("Landing.bp");
    let bytes: Vec<u8> = (0..=255u8).cycle().take(70_000).collect();
    let grants = Grants::new();
    let dialogs = StubDialogs::answering([Some(path.clone()), Some(path.clone())]);
    let service = FsService {
        grants: &grants,
        dialogs: &dialogs,
    };

    let saved = service
        .save_dialog("Untitled.bp", &bp())
        .expect("not cancelled");
    assert_eq!(saved.name, "Landing.bp");
    assert_eq!(saved.path, path);
    assert!(!path.exists(), "the save dialog alone writes nothing");
    service.write(saved.id, &bytes).unwrap();

    let opened = service.open_dialog(&bp()).expect("not cancelled");
    assert_ne!(opened.id, saved.id, "every dialog grants a new id");
    assert_eq!(service.read(opened.id).unwrap(), bytes);
    assert_eq!(fs::read(&path).unwrap(), bytes);
    assert_eq!(entries(dir.path()), ["Landing.bp"]);
    assert_eq!(
        *dialogs.calls.borrow(),
        [Call::Save("Untitled.bp".into()), Call::Open(bp())]
    );
}

#[test]
fn saving_again_to_the_same_id_replaces_the_file() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("doc.bp");
    let grants = Grants::new();
    let dialogs = StubDialogs::answering([Some(path.clone())]);
    let service = FsService {
        grants: &grants,
        dialogs: &dialogs,
    };

    let saved = service.save_dialog("doc.bp", &bp()).unwrap();
    service.write(saved.id, b"first").unwrap();
    service.write(saved.id, b"second").unwrap();

    assert_eq!(fs::read(&path).unwrap(), b"second");
    assert_eq!(entries(dir.path()), ["doc.bp"]);
}

#[test]
fn cancel_gives_none_and_writes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let grants = Grants::new();
    let dialogs = StubDialogs::answering([None, None]);
    let service = FsService {
        grants: &grants,
        dialogs: &dialogs,
    };

    assert_eq!(service.save_dialog("doc.bp", &bp()), None);
    assert_eq!(service.open_dialog(&bp()), None);

    assert!(entries(dir.path()).is_empty());
    assert_eq!(grants.path(1), None, "cancel grants nothing");
}

#[test]
fn unknown_ids_are_not_granted() {
    let dir = tempfile::tempdir().unwrap();
    let grants = Grants::new();
    let dialogs = StubDialogs::default();
    let service = FsService {
        grants: &grants,
        dialogs: &dialogs,
    };

    for id in [0, 1, u64::MAX] {
        assert_eq!(
            service.write(id, b"x").unwrap_err().code,
            FsErrorCode::NotGranted
        );
        assert_eq!(service.read(id).unwrap_err().code, FsErrorCode::NotGranted);
    }
    assert!(entries(dir.path()).is_empty());
    assert!(dialogs.calls.borrow().is_empty());
}

#[test]
fn ids_from_another_grant_table_are_not_granted() {
    let dir = tempfile::tempdir().unwrap();
    let other = Grants::new();
    let dialogs = StubDialogs::answering([Some(dir.path().join("doc.bp"))]);
    let issued = FsService {
        grants: &other,
        dialogs: &dialogs,
    }
    .save_dialog("doc.bp", &bp())
    .unwrap();

    let grants = Grants::new();
    let service = FsService {
        grants: &grants,
        dialogs: &dialogs,
    };

    assert_eq!(
        service.write(issued.id, b"x").unwrap_err().code,
        FsErrorCode::NotGranted
    );
    assert!(entries(dir.path()).is_empty());
}

#[test]
fn save_as_without_the_extension_appends_it() {
    let dir = tempfile::tempdir().unwrap();
    let grants = Grants::new();
    let dialogs = StubDialogs::answering([Some(dir.path().join("Landing"))]);
    let service = FsService {
        grants: &grants,
        dialogs: &dialogs,
    };

    let saved = service.save_dialog("Untitled.bp", &bp()).unwrap();
    service.write(saved.id, b"bytes").unwrap();

    assert_eq!(saved.name, "Landing.bp");
    assert_eq!(saved.path, dir.path().join("Landing.bp"));
    assert_eq!(entries(dir.path()), ["Landing.bp"]);
}

#[test]
fn save_as_with_an_accepted_extension_in_another_case_keeps_it() {
    let dir = tempfile::tempdir().unwrap();
    let grants = Grants::new();
    let dialogs = StubDialogs::answering([Some(dir.path().join("Landing.BP"))]);
    let service = FsService {
        grants: &grants,
        dialogs: &dialogs,
    };

    assert_eq!(
        service.save_dialog("Untitled.bp", &bp()).unwrap().name,
        "Landing.BP"
    );
}

#[test]
fn appended_extension_that_exists_asks_again_with_the_new_name() {
    let dir = tempfile::tempdir().unwrap();
    let existing = dir.path().join("Landing.bp");
    fs::write(&existing, b"keep").unwrap();
    let grants = Grants::new();
    // The user types "Landing"; Landing.bp exists, so the dialog comes back with that name
    // filled in and the OS overwrite prompt is the user's to answer. Here they cancel.
    let dialogs = StubDialogs::answering([Some(dir.path().join("Landing")), None]);
    let service = FsService {
        grants: &grants,
        dialogs: &dialogs,
    };

    assert_eq!(service.save_dialog("Untitled.bp", &bp()), None);
    assert_eq!(
        *dialogs.calls.borrow(),
        [
            Call::Save("Untitled.bp".into()),
            Call::Save("Landing.bp".into())
        ]
    );
    assert_eq!(fs::read(&existing).unwrap(), b"keep");

    // Second round: they confirm the overwrite this time.
    dialogs
        .answers
        .borrow_mut()
        .extend([Some(dir.path().join("Landing")), Some(existing.clone())]);
    let saved = service.save_dialog("Untitled.bp", &bp()).unwrap();
    assert_eq!(saved.path, existing);
}

#[test]
fn reading_a_file_deleted_after_the_grant_is_not_found() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("doc.bp");
    fs::write(&path, b"bytes").unwrap();
    let grants = Grants::new();
    let dialogs = StubDialogs::answering([Some(path.clone())]);
    let service = FsService {
        grants: &grants,
        dialogs: &dialogs,
    };

    let opened = service.open_dialog(&bp()).unwrap();
    fs::remove_file(&path).unwrap();

    assert_eq!(
        service.read(opened.id).unwrap_err().code,
        FsErrorCode::NotFound
    );
}

#[test]
fn an_over_limit_file_is_too_large_to_read() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("huge.bp");
    // Sparse: takes no disk space.
    fs::File::create(&path)
        .unwrap()
        .set_len(bp_fs::MAX_FILE_BYTES + 1)
        .unwrap();
    let grants = Grants::new();
    let dialogs = StubDialogs::answering([Some(path.clone())]);
    let service = FsService {
        grants: &grants,
        dialogs: &dialogs,
    };

    let opened = service.open_dialog(&bp()).unwrap();

    assert_eq!(
        service.read(opened.id).unwrap_err().code,
        FsErrorCode::TooLarge
    );
}

#[test]
fn an_over_limit_write_is_too_large_and_touches_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("doc.bp");
    fs::write(&path, b"original").unwrap();
    let grants = Grants::new();
    let dialogs = StubDialogs::answering([Some(path.clone())]);
    let service = FsService {
        grants: &grants,
        dialogs: &dialogs,
    };
    let saved = service.save_dialog("doc.bp", &bp()).unwrap();
    // Zeroed allocation: the pages are never touched, because the size check comes first.
    let huge = vec![0u8; bp_fs::MAX_FILE_BYTES as usize + 1];

    assert_eq!(
        service.write(saved.id, &huge).unwrap_err().code,
        FsErrorCode::TooLarge
    );
    assert_eq!(fs::read(&path).unwrap(), b"original");
    assert_eq!(entries(dir.path()), ["doc.bp"]);
}

#[test]
fn a_read_only_file_is_permission_denied() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("doc.bp");
    fs::write(&path, b"original").unwrap();
    let mut perms = fs::metadata(&path).unwrap().permissions();
    perms.set_readonly(true);
    fs::set_permissions(&path, perms.clone()).unwrap();
    let grants = Grants::new();
    let dialogs = StubDialogs::answering([Some(path.clone())]);
    let service = FsService {
        grants: &grants,
        dialogs: &dialogs,
    };
    let opened = service.open_dialog(&bp()).unwrap();

    let error = service.write(opened.id, b"new").unwrap_err();

    assert_eq!(error.code, FsErrorCode::PermissionDenied);
    assert_eq!(fs::read(&path).unwrap(), b"original");
    assert_eq!(entries(dir.path()), ["doc.bp"]);
    #[allow(clippy::permissions_set_readonly_false)]
    perms.set_readonly(false);
    fs::set_permissions(&path, perms).unwrap();
}

#[cfg(unix)]
#[test]
fn save_as_over_a_planted_link_to_another_file_type_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let victim = dir.path().join("bashrc");
    let link = dir.path().join("Untitled.bp");
    fs::write(&victim, b"export PATH").unwrap();
    std::os::unix::fs::symlink(&victim, &link).unwrap();
    let grants = Grants::new();
    let dialogs = StubDialogs::answering([Some(link.clone())]);
    let service = FsService {
        grants: &grants,
        dialogs: &dialogs,
    };
    let saved = service.save_dialog("Untitled.bp", &bp()).unwrap();

    let error = service.write(saved.id, b"PK zip bytes").unwrap_err();

    assert_eq!(error.code, FsErrorCode::PermissionDenied);
    assert_eq!(fs::read(&victim).unwrap(), b"export PATH");
    assert_eq!(entries(dir.path()), ["Untitled.bp", "bashrc"]);
}

#[test]
fn the_suggested_name_is_sanitized_before_the_dialog_sees_it() {
    let grants = Grants::new();
    let dialogs = StubDialogs::answering([None]);
    let service = FsService {
        grants: &grants,
        dialogs: &dialogs,
    };

    assert_eq!(service.save_dialog("../secret/\0Landing.bp", &bp()), None);

    assert_eq!(
        *dialogs.calls.borrow(),
        [Call::Save("..secretLanding.bp".into())]
    );
}
