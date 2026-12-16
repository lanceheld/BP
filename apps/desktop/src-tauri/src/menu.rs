//! The native menu bar (ADR 0018). The page sends its menu as data; this module checks it, builds
//! it with `tauri::menu` and sends the id of a chosen item back. Validation, accelerators and
//! labels are plain functions, so `cargo test` covers them; the builder is thin because building
//! a real menu needs a display and the main thread (#145).
//!
//! The same code runs on every OS. `native_menu` is the one place that decides whether it is
//! used: macOS, or a debug build on another OS that asks for it with `BP_NATIVE_MENU`.

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, PoisonError};

use serde::Deserialize;
use tauri::ipc::Channel;
use tauri::menu::{
    IsMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu, HELP_SUBMENU_ID,
    WINDOW_SUBMENU_ID,
};
use tauri::{AppHandle, Manager, State, Wry};

/// macOS; elsewhere only a debug build that asks for it, to look at the bar.
pub fn native_menu() -> bool {
    cfg!(target_os = "macos")
        || (cfg!(debug_assertions) && std::env::var_os("BP_NATIVE_MENU").is_some())
}

/// Quit is ours, not the system's: the system's ends the process without a close request, so
/// unsaved changes would be dropped (ADR 0016 §5). Rust supplies its label, not the page.
pub const QUIT_ID: &str = "quit";
const QUIT_LABEL: &str = "Quit Blank Page";
const QUIT_KEYS: &str = "CmdOrCtrl+Q";
/// Rust's id for a page's item, so that a page item can't pose as `quit`.
const PAGE_ITEM_PREFIX: &str = "cmd:";
const PAGE_SUBMENU_PREFIX: &str = "menu:";

const MAX_NODES: usize = 500;
const MAX_DEPTH: usize = 4;
const MAX_ID_LEN: usize = 100;
const MAX_LABEL_LEN: usize = 200;

/// The page's `MenuNode` (`packages/platform/src/menu.ts`).
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum MenuNode {
    Item {
        id: String,
        label: String,
        keys: Option<String>,
        enabled: bool,
        checked: Option<bool>,
    },
    Submenu {
        id: String,
        label: String,
        items: Vec<MenuNode>,
    },
    Separator,
    System {
        role: SystemRole,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SystemRole {
    Services,
    Hide,
    HideOthers,
    ShowAll,
    Quit,
    Minimize,
    Zoom,
    Fullscreen,
    BringAllToFront,
    Cut,
    Copy,
    Paste,
}

/// What `menu_update` changes: the label and `enabled` of one item.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct ItemUpdate {
    pub id: String,
    pub label: String,
    pub enabled: bool,
}

// ---- Validation -------------------------------------------------------------------------------

fn valid_id(id: &str) -> bool {
    (1..=MAX_ID_LEN).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

fn check_label(label: &str) -> Result<(), String> {
    if !(1..=MAX_LABEL_LEN).contains(&label.chars().count()) {
        return Err(format!("a label must have 1 to {MAX_LABEL_LEN} characters"));
    }
    if label.chars().any(char::is_control) {
        return Err("a label must not have control characters".to_string());
    }
    Ok(())
}

const MODIFIERS: [&str; 4] = ["Ctrl", "Mod", "Alt", "Shift"];
/// The key names of `Key` in `packages/platform/src/menu.ts`, besides a letter or digit.
const NAMED_KEYS: &[&str] = &[
    "F1",
    "F2",
    "F3",
    "F4",
    "F5",
    "F6",
    "F7",
    "F8",
    "F9",
    "F10",
    "F11",
    "F12",
    "Comma",
    "Period",
    "Equal",
    "Minus",
    "Quote",
    "Semicolon",
    "BracketLeft",
    "BracketRight",
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "Backspace",
    "Delete",
    "Enter",
    "Escape",
    "Space",
    "Tab",
];

fn valid_key(key: &str) -> bool {
    let mut chars = key.chars();
    let single = matches!(
        (chars.next(), chars.next()),
        (Some(c), None) if c.is_ascii_uppercase() || c.is_ascii_digit()
    );
    single || NAMED_KEYS.contains(&key)
}

/// The modifiers (as `MODIFIERS` indexes) and the key of `keys`, in the grammar of ADR 0017 §4:
/// `Ctrl+`, `Mod+`, `Alt+` and `Shift+` in that order, each at most once, then one key.
fn parse_keys(keys: &str) -> Option<(Vec<usize>, &str)> {
    let mut parts: Vec<&str> = keys.split('+').collect();
    let key = parts.pop().filter(|key| valid_key(key))?;
    let mut indexes = Vec::new();
    let mut next = 0;
    for part in parts {
        let index = MODIFIERS.iter().position(|m| *m == part)?;
        if index < next {
            return None;
        }
        indexes.push(index);
        next = index + 1;
    }
    Some((indexes, key))
}

/// The accelerator to register for `keys`, in Tauri's spelling, or `None`. Only keys with `Mod`
/// are registered: a bare Backspace, `Alt+1` or `Alt+Shift+K` would type or delete in text fields,
/// and an item can't show a key without registering it (ADR 0018 §2).
pub fn accelerator(keys: &str) -> Option<String> {
    let (modifiers, key) = parse_keys(keys)?;
    if !modifiers.contains(&1) {
        return None;
    }
    let mut parts: Vec<&str> = modifiers
        .iter()
        .map(|&i| if i == 1 { "CmdOrCtrl" } else { MODIFIERS[i] })
        .collect();
    parts.push(key);
    Some(parts.join("+"))
}

/// `&` starts a mnemonic in a native label, so a literal one is doubled.
pub fn escape_label(label: &str) -> String {
    label.replace('&', "&&")
}

struct Walk {
    nodes: usize,
    ids: HashSet<String>,
    quits: usize,
}

impl Walk {
    fn check_id(&mut self, id: &str) -> Result<(), String> {
        if !valid_id(id) {
            return Err(format!(
                "an id must have 1 to {MAX_ID_LEN} characters from A-Z, a-z, 0-9, '.', '_' and '-'"
            ));
        }
        if !self.ids.insert(id.to_string()) {
            return Err(format!("the id {id} is used twice"));
        }
        Ok(())
    }

    fn visit(&mut self, nodes: &[MenuNode], depth: usize) -> Result<(), String> {
        for node in nodes {
            self.nodes += 1;
            if self.nodes > MAX_NODES {
                return Err(format!("a menu can have at most {MAX_NODES} nodes"));
            }
            if depth == 1 && !matches!(node, MenuNode::Submenu { .. }) {
                return Err("only submenus can be at the top of the menu bar".to_string());
            }
            match node {
                MenuNode::Item {
                    id,
                    label,
                    keys,
                    checked,
                    ..
                } => {
                    self.check_id(id)?;
                    check_label(label)?;
                    if let Some(keys) = keys {
                        if parse_keys(keys).is_none() {
                            return Err(format!("{keys:?} is not a valid key"));
                        }
                    }
                    if checked.is_some() {
                        return Err("checked items are not supported yet".to_string());
                    }
                }
                MenuNode::Submenu { id, label, items } => {
                    if depth > MAX_DEPTH {
                        return Err(format!("a menu can have at most {MAX_DEPTH} levels"));
                    }
                    self.check_id(id)?;
                    check_label(label)?;
                    self.visit(items, depth + 1)?;
                }
                MenuNode::Separator => {}
                MenuNode::System { role } => {
                    if *role == SystemRole::Quit {
                        self.quits += 1;
                    }
                }
            }
        }
        Ok(())
    }
}

/// Checks a whole menu before anything is built, so that an error leaves the old menu.
pub fn validate(nodes: &[MenuNode]) -> Result<(), String> {
    let mut walk = Walk {
        nodes: 0,
        ids: HashSet::new(),
        quits: 0,
    };
    walk.visit(nodes, 1)?;
    if walk.quits != 1 {
        return Err("the menu must have the Quit item exactly once".to_string());
    }
    Ok(())
}

pub fn validate_updates(updates: &[ItemUpdate]) -> Result<(), String> {
    if updates.len() > MAX_NODES {
        return Err(format!("at most {MAX_NODES} items can change at once"));
    }
    for update in updates {
        if !valid_id(&update.id) {
            return Err("an id must have 1 to 100 valid characters".to_string());
        }
        check_label(&update.label)?;
    }
    Ok(())
}

/// The bar shown before the page has loaded (and kept if it never does): enough to hide, quit and
/// minimize. `menu_set` replaces it.
pub fn small_bar() -> Vec<MenuNode> {
    let system = |role| MenuNode::System { role };
    vec![
        MenuNode::Submenu {
            id: "app".to_string(),
            label: "Blank Page".to_string(),
            items: vec![
                system(SystemRole::Hide),
                system(SystemRole::HideOthers),
                system(SystemRole::ShowAll),
                MenuNode::Separator,
                system(SystemRole::Quit),
            ],
        },
        MenuNode::Submenu {
            id: "window".to_string(),
            label: "Window".to_string(),
            items: vec![system(SystemRole::Minimize)],
        },
    ]
}

// ---- Building ---------------------------------------------------------------------------------

type Boxed = Box<dyn IsMenuItem<Wry>>;

struct Built {
    menu: Menu<Wry>,
    /// The page's items by the page's id, for `menu_update`.
    items: HashMap<String, MenuItem<Wry>>,
}

fn system_item(app: &AppHandle, role: SystemRole) -> tauri::Result<Boxed> {
    Ok(match role {
        SystemRole::Quit => Box::new(MenuItem::with_id(
            app,
            QUIT_ID,
            QUIT_LABEL,
            true,
            Some(QUIT_KEYS),
        )?),
        SystemRole::Services => Box::new(PredefinedMenuItem::services(app, None)?),
        SystemRole::Hide => Box::new(PredefinedMenuItem::hide(app, None)?),
        SystemRole::HideOthers => Box::new(PredefinedMenuItem::hide_others(app, None)?),
        SystemRole::ShowAll => Box::new(PredefinedMenuItem::show_all(app, None)?),
        SystemRole::Minimize => Box::new(PredefinedMenuItem::minimize(app, None)?),
        SystemRole::Zoom => Box::new(PredefinedMenuItem::maximize(app, None)?),
        SystemRole::Fullscreen => Box::new(PredefinedMenuItem::fullscreen(app, None)?),
        SystemRole::BringAllToFront => Box::new(PredefinedMenuItem::bring_all_to_front(app, None)?),
        SystemRole::Cut => Box::new(PredefinedMenuItem::cut(app, None)?),
        SystemRole::Copy => Box::new(PredefinedMenuItem::copy(app, None)?),
        SystemRole::Paste => Box::new(PredefinedMenuItem::paste(app, None)?),
    })
}

fn build_level(
    app: &AppHandle,
    nodes: &[MenuNode],
    depth: usize,
    items: &mut HashMap<String, MenuItem<Wry>>,
) -> tauri::Result<Vec<Boxed>> {
    let mut built: Vec<Boxed> = Vec::with_capacity(nodes.len());
    for node in nodes {
        built.push(match node {
            MenuNode::Item {
                id,
                label,
                keys,
                enabled,
                ..
            } => {
                let accelerator = keys.as_deref().and_then(accelerator);
                let item = MenuItem::with_id(
                    app,
                    format!("{PAGE_ITEM_PREFIX}{id}"),
                    escape_label(label),
                    *enabled,
                    accelerator,
                )?;
                items.insert(id.clone(), item.clone());
                Box::new(item)
            }
            MenuNode::Submenu {
                id,
                label,
                items: children,
            } => {
                let children = build_level(app, children, depth + 1, items)?;
                let refs: Vec<&dyn IsMenuItem<Wry>> = children.iter().map(|c| c.as_ref()).collect();
                // These two ids make macOS add its window list and its Search field.
                let tauri_id = match (depth, id.as_str()) {
                    (1, "window") => WINDOW_SUBMENU_ID.to_string(),
                    (1, "help") => HELP_SUBMENU_ID.to_string(),
                    _ => format!("{PAGE_SUBMENU_PREFIX}{id}"),
                };
                Box::new(Submenu::with_id_and_items(
                    app,
                    tauri_id,
                    escape_label(label),
                    true,
                    &refs,
                )?)
            }
            MenuNode::Separator => Box::new(PredefinedMenuItem::separator(app)?),
            MenuNode::System { role } => system_item(app, *role)?,
        });
    }
    Ok(built)
}

fn build(app: &AppHandle, nodes: &[MenuNode]) -> tauri::Result<Built> {
    let mut items = HashMap::new();
    let top = build_level(app, nodes, 1, &mut items)?;
    let refs: Vec<&dyn IsMenuItem<Wry>> = top.iter().map(|c| c.as_ref()).collect();
    Ok(Built {
        menu: Menu::with_items(app, &refs)?,
        items,
    })
}

/// Shows the small bar, if the native bar is used. Called in `setup`, before the window exists.
pub fn install_small_bar(app: &AppHandle) -> tauri::Result<()> {
    if native_menu() {
        let built = build(app, &small_bar())?;
        app.set_menu(built.menu)?;
    }
    Ok(())
}

// ---- State and commands -----------------------------------------------------------------------

/// What the page's bar needs afterwards. The app has one page.
#[derive(Default)]
pub struct MenuState {
    channel: Mutex<Option<Channel<String>>>,
    items: Mutex<HashMap<String, MenuItem<Wry>>>,
}

impl MenuState {
    /// Never call into Tauri, or drop what is returned, while a lock is held: dropping a channel
    /// calls the page, and a menu call may run events on this thread.
    fn replace(
        &self,
        items: HashMap<String, MenuItem<Wry>>,
        channel: Channel<String>,
    ) -> (HashMap<String, MenuItem<Wry>>, Option<Channel<String>>) {
        let earlier_channel = self
            .channel
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .replace(channel);
        let earlier_items = std::mem::replace(
            &mut *self.items.lock().unwrap_or_else(PoisonError::into_inner),
            items,
        );
        (earlier_items, earlier_channel)
    }

    fn channel(&self) -> Option<Channel<String>> {
        self.channel
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    fn item(&self, id: &str) -> Option<MenuItem<Wry>> {
        self.items
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(id)
            .cloned()
    }
}

/// Builds the whole bar and shows it. Sync, so it runs on the main thread, which menus need.
#[tauri::command]
pub fn menu_set(
    app: AppHandle,
    state: State<'_, MenuState>,
    nodes: Vec<MenuNode>,
    on_command: Channel<String>,
) -> Result<(), String> {
    if !native_menu() {
        return Err("this system does not use the native menu bar".to_string());
    }
    validate(&nodes)?;
    let built = build(&app, &nodes).map_err(|error| error.to_string())?;
    let earlier_menu = app
        .set_menu(built.menu)
        .map_err(|error| error.to_string())?;
    let earlier = state.replace(built.items, on_command);
    drop((earlier_menu, earlier));
    Ok(())
}

/// Changes the label and `enabled` of items by id. Unknown ids are ignored.
#[tauri::command]
pub fn menu_update(state: State<'_, MenuState>, items: Vec<ItemUpdate>) -> Result<(), String> {
    validate_updates(&items)?;
    for update in items {
        if let Some(item) = state.item(&update.id) {
            item.set_text(escape_label(&update.label))
                .map_err(|error| error.to_string())?;
            item.set_enabled(update.enabled)
                .map_err(|error| error.to_string())?;
        }
    }
    Ok(())
}

pub fn on_menu_event(app: &AppHandle, event: MenuEvent) {
    let id = event.id().as_ref();
    if id == QUIT_ID {
        match app.get_webview_window("main") {
            // Not destroy(): this one asks first (ADR 0016 §5).
            Some(window) => {
                let _ = window.close();
            }
            None => app.exit(0),
        }
    } else if let Some(page_id) = id.strip_prefix(PAGE_ITEM_PREFIX) {
        if let Some(channel) = app.state::<MenuState>().channel() {
            let _ = channel.send(page_id.to_string());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(id: &str) -> MenuNode {
        MenuNode::Item {
            id: id.to_string(),
            label: "Label".to_string(),
            keys: None,
            enabled: true,
            checked: None,
        }
    }

    fn submenu(id: &str, items: Vec<MenuNode>) -> MenuNode {
        MenuNode::Submenu {
            id: id.to_string(),
            label: "Menu".to_string(),
            items,
        }
    }

    fn quit() -> MenuNode {
        MenuNode::System {
            role: SystemRole::Quit,
        }
    }

    /// A valid bar to change one thing in.
    fn bar(items: Vec<MenuNode>) -> Vec<MenuNode> {
        let mut all = vec![quit()];
        all.extend(items);
        vec![submenu("app", all)]
    }

    fn refused(nodes: &[MenuNode]) -> String {
        validate(nodes).expect_err("should be refused")
    }

    /// `resolveMenu(MENU_BAR, 'mac', <clean state>)`, which Vitest compares with the code.
    fn fixture() -> Vec<MenuNode> {
        serde_json::from_str(include_str!(
            "../../../../packages/ui/src/menus/mac-menu.fixture.json"
        ))
        .expect("the fixture is a list of nodes")
    }

    fn every_key(nodes: &[MenuNode], keys: &mut Vec<String>) {
        for node in nodes {
            match node {
                MenuNode::Item { keys: Some(k), .. } => keys.push(k.clone()),
                MenuNode::Submenu { items, .. } => every_key(items, keys),
                _ => {}
            }
        }
    }

    #[test]
    fn the_fixture_passes_validation() {
        let nodes = fixture();
        assert_eq!(validate(&nodes), Ok(()));
        let names: Vec<&str> = nodes
            .iter()
            .filter_map(|node| match node {
                MenuNode::Submenu { label, .. } => Some(label.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(
            names,
            [
                "Blank Page",
                "File",
                "Edit",
                "Object",
                "Plugins",
                "View",
                "Window",
                "Help"
            ]
        );
    }

    #[test]
    fn every_accelerator_of_the_fixture_parses() {
        let mut keys = Vec::new();
        every_key(&fixture(), &mut keys);
        assert!(keys.len() > 30, "only {} keys", keys.len());
        let mut registered = 0;
        for key in &keys {
            if let Some(accelerator) = accelerator(key) {
                registered += 1;
                // Tauri drops an accelerator that muda can't parse, without a word.
                assert!(
                    accelerator
                        .parse::<muda::accelerator::Accelerator>()
                        .is_ok(),
                    "{key} became {accelerator}, which muda can't parse"
                );
            }
        }
        assert!(registered > 20, "only {registered} registered");
        assert!(QUIT_KEYS.parse::<muda::accelerator::Accelerator>().is_ok());
    }

    #[test]
    fn mod_becomes_cmd_or_ctrl() {
        assert_eq!(
            accelerator("Mod+Shift+S").as_deref(),
            Some("CmdOrCtrl+Shift+S")
        );
        assert_eq!(accelerator("Mod+Z").as_deref(), Some("CmdOrCtrl+Z"));
        assert_eq!(
            accelerator("Ctrl+Mod+F").as_deref(),
            Some("Ctrl+CmdOrCtrl+F")
        );
        assert_eq!(
            accelerator("Mod+Alt+ArrowUp").as_deref(),
            Some("CmdOrCtrl+Alt+ArrowUp")
        );
    }

    #[test]
    fn keys_without_mod_are_not_registered() {
        assert_eq!(accelerator("Backspace"), None);
        assert_eq!(accelerator("Alt+1"), None);
        assert_eq!(accelerator("Alt+Shift+K"), None);
        assert_eq!(accelerator("Ctrl+Shift+A"), None);
        assert_eq!(accelerator("F1"), None);
    }

    #[test]
    fn keys_outside_the_grammar_give_nothing() {
        for bad in [
            "",
            "+",
            "mod+z",
            "Mod+z",
            "Mod+",
            "Shift+Mod+Z",
            "Mod+Mod+Z",
            "Cmd+Z",
            "Mod+Z+X",
            "Mod+F13",
            "Mod+Plus",
            "Mod+ ",
        ] {
            assert_eq!(accelerator(bad), None, "{bad:?}");
            assert!(parse_keys(bad).is_none(), "{bad:?}");
        }
    }

    #[test]
    fn ampersands_are_doubled() {
        assert_eq!(escape_label("A & B"), "A && B");
        assert_eq!(escape_label("&&"), "&&&&");
        assert_eq!(escape_label("Open…"), "Open…");
    }

    #[test]
    fn a_small_valid_bar_passes() {
        assert_eq!(validate(&bar(vec![item("file.new")])), Ok(()));
    }

    #[test]
    fn nodes_are_counted() {
        let many = |n: usize| bar((0..n).map(|i| item(&format!("i{i}"))).collect());
        // The submenu and Quit are two of the nodes.
        assert_eq!(validate(&many(MAX_NODES - 2)), Ok(()));
        assert!(refused(&many(MAX_NODES - 1)).contains("500"));
        let separators = bar(vec![MenuNode::Separator; MAX_NODES]);
        assert!(refused(&separators).contains("500"));
    }

    #[test]
    fn levels_are_limited() {
        let nested = |levels: usize| {
            let mut node = item("deep");
            for level in (1..=levels).rev() {
                node = submenu(&format!("s{level}"), vec![node]);
            }
            vec![submenu("app", vec![quit()]), node]
        };
        assert_eq!(validate(&nested(MAX_DEPTH)), Ok(()));
        assert!(refused(&nested(MAX_DEPTH + 1)).contains("levels"));
    }

    #[test]
    fn only_submenus_are_at_the_top() {
        for top in [item("a"), MenuNode::Separator, quit()] {
            let nodes = vec![top, submenu("app", vec![quit()])];
            assert!(refused(&nodes).contains("top"), "{nodes:?}");
        }
    }

    #[test]
    fn ids_are_checked() {
        assert_eq!(validate(&bar(vec![item("A-z_0.9")])), Ok(()));
        assert_eq!(validate(&bar(vec![item(&"a".repeat(100))])), Ok(()));
        for bad in ["", "a b", "a:b", "é", "a/b", &"a".repeat(101)] {
            assert!(refused(&bar(vec![item(bad)])).contains("id"), "{bad:?}");
        }
        assert!(refused(&bar(vec![item("x"), item("x")])).contains("twice"));
        // Items and submenus share the ids.
        assert!(refused(&bar(vec![item("app")])).contains("twice"));
        assert!(refused(&[submenu("app", vec![quit()]), submenu("app", vec![])]).contains("twice"));
        let bad_submenu = vec![submenu("a b", vec![quit()])];
        assert!(refused(&bad_submenu).contains("id"));
    }

    #[test]
    fn labels_are_checked() {
        let labelled = |label: &str| {
            bar(vec![MenuNode::Item {
                id: "x".to_string(),
                label: label.to_string(),
                keys: None,
                enabled: true,
                checked: None,
            }])
        };
        assert_eq!(validate(&labelled("Open…")), Ok(()));
        assert_eq!(validate(&labelled(&"é".repeat(200))), Ok(()));
        for bad in ["", "a\nb", "a\u{0}b", "a\tb", "\u{7f}"] {
            assert!(refused(&labelled(bad)).contains("label"), "{bad:?}");
        }
        assert!(refused(&labelled(&"a".repeat(201))).contains("label"));
        let named = vec![MenuNode::Submenu {
            id: "app".to_string(),
            label: String::new(),
            items: vec![quit()],
        }];
        assert!(refused(&named).contains("label"));
    }

    #[test]
    fn quit_must_be_there_exactly_once() {
        assert!(refused(&[submenu("app", vec![item("a")])]).contains("Quit"));
        assert!(refused(&[]).contains("Quit"));
        assert!(refused(&[submenu("app", vec![quit(), quit()])]).contains("Quit"));
        let two = vec![submenu("a", vec![quit()]), submenu("b", vec![quit()])];
        assert!(refused(&two).contains("Quit"));
    }

    #[test]
    fn keys_are_checked() {
        let keyed = |keys: &str| {
            bar(vec![MenuNode::Item {
                id: "x".to_string(),
                label: "X".to_string(),
                keys: Some(keys.to_string()),
                enabled: true,
                checked: None,
            }])
        };
        assert_eq!(validate(&keyed("Mod+Shift+S")), Ok(()));
        assert_eq!(validate(&keyed("Backspace")), Ok(())); // valid, only not registered
        assert!(refused(&keyed("Shift+Mod+S")).contains("key"));
        assert!(refused(&keyed("")).contains("key"));
    }

    #[test]
    fn a_checked_item_is_refused() {
        for checked in [true, false] {
            let nodes = bar(vec![MenuNode::Item {
                id: "x".to_string(),
                label: "X".to_string(),
                keys: None,
                enabled: true,
                checked: Some(checked),
            }]);
            assert!(refused(&nodes).contains("checked"));
        }
    }

    #[test]
    fn updates_are_checked() {
        let update = |id: &str, label: &str| ItemUpdate {
            id: id.to_string(),
            label: label.to_string(),
            enabled: true,
        };
        assert_eq!(
            validate_updates(&[update("edit.undo", "Undo Move")]),
            Ok(())
        );
        assert!(validate_updates(&[update("a b", "X")]).is_err());
        assert!(validate_updates(&[update("a", "")]).is_err());
        assert!(validate_updates(&[update("a", "x\ny")]).is_err());
        let many: Vec<ItemUpdate> = (0..=MAX_NODES).map(|_| update("a", "X")).collect();
        assert!(validate_updates(&many).is_err());
    }

    #[test]
    fn the_small_bar_is_valid_and_has_quit() {
        let nodes = small_bar();
        assert_eq!(validate(&nodes), Ok(()));
        let MenuNode::Submenu { items, .. } = &nodes[0] else {
            panic!("the first node is the app menu");
        };
        assert!(items.contains(&quit()));
    }

    #[test]
    fn a_page_item_cannot_pose_as_quit() {
        // Rust prefixes the page's ids, so the id `quit` becomes `cmd:quit`, which isn't QUIT_ID.
        assert_ne!(format!("{PAGE_ITEM_PREFIX}{QUIT_ID}"), QUIT_ID);
        assert_ne!(format!("{PAGE_SUBMENU_PREFIX}{QUIT_ID}"), QUIT_ID);
        assert_eq!(validate(&bar(vec![item("quit")])), Ok(()));
    }

    #[test]
    fn nodes_deserialize_from_the_pages_json() {
        let nodes: Vec<MenuNode> = serde_json::from_str(
            r#"[{"kind":"submenu","id":"app","label":"Blank Page","items":[
                {"kind":"item","id":"file.new","label":"New","keys":"Mod+N","enabled":true,"checked":null},
                {"kind":"separator"},
                {"kind":"system","role":"hideOthers"},
                {"kind":"system","role":"quit"}]}]"#,
        )
        .unwrap();
        assert_eq!(validate(&nodes), Ok(()));
        assert!(
            serde_json::from_str::<MenuNode>(r#"{"kind":"system","role":"selfDestruct"}"#).is_err()
        );
    }

    #[test]
    fn the_fixture_has_every_role_the_page_can_send() {
        // Every role is built by `system_item`, whose match is exhaustive, so a new role has to be
        // handled there; this checks that the names agree with the page's `SystemRole`.
        for role in [
            "services",
            "hide",
            "hideOthers",
            "showAll",
            "quit",
            "minimize",
            "zoom",
            "fullscreen",
            "bringAllToFront",
            "cut",
            "copy",
            "paste",
        ] {
            let json = format!(r#"{{"kind":"system","role":"{role}"}}"#);
            assert!(serde_json::from_str::<MenuNode>(&json).is_ok(), "{role}");
        }
    }
}
