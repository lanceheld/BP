//! Decides whether closing the window waits for the page (ADR 0016 §1). No Tauri types here, so
//! `cargo test` covers every path.

/// What to do with a request to close the window. `C` is the way to reach the page.
#[derive(Debug, PartialEq, Eq)]
pub enum CloseAction<C> {
    /// The page never asked to be told, so it has nothing to lose.
    Close,
    /// The page or the user is already being asked.
    Ignore,
    /// Keep the window open and send `id` to the page.
    Ask { channel: C, id: u64 },
}

#[derive(Debug, PartialEq, Eq)]
enum State {
    Idle,
    /// The page hasn't dealt with this request yet.
    Waiting(u64),
    /// It took too long, so the native dialog is open.
    Dialog,
}

#[derive(Debug)]
pub struct CloseGuard<C: Clone> {
    channel: Option<C>,
    last_id: u64,
    state: State,
}

impl<C: Clone> CloseGuard<C> {
    pub fn new() -> Self {
        Self {
            channel: None,
            last_id: 0,
            state: State::Idle,
        }
    }

    /// From now on, closes wait for the page behind `channel`. A request that an earlier page
    /// didn't answer is forgotten. Returns the earlier channel, because dropping it runs code
    /// that the caller shouldn't run under a lock.
    pub fn guard(&mut self, channel: C) -> Option<C> {
        if let State::Waiting(_) = self.state {
            self.state = State::Idle;
        }
        self.channel.replace(channel)
    }

    /// The user asked to close the window.
    pub fn request(&mut self) -> CloseAction<C> {
        let Some(channel) = &self.channel else {
            return CloseAction::Close;
        };
        if self.state != State::Idle {
            return CloseAction::Ignore;
        }
        self.last_id += 1;
        self.state = State::Waiting(self.last_id);
        CloseAction::Ask {
            channel: channel.clone(),
            id: self.last_id,
        }
    }

    /// The page has dealt with request `id`. Any other id is ignored.
    pub fn handled(&mut self, id: u64) {
        if self.state == State::Waiting(id) {
            self.state = State::Idle;
        }
    }

    /// Time is up for request `id`. True if it is still waiting: show the native dialog, and call
    /// `dismissed` when it closes.
    pub fn overdue(&mut self, id: u64) -> bool {
        let waiting = self.state == State::Waiting(id);
        if waiting {
            self.state = State::Dialog;
        }
        waiting
    }

    /// The native dialog has closed.
    pub fn dismissed(&mut self) {
        self.state = State::Idle;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PAGE: &str = "page";

    fn guarded() -> CloseGuard<&'static str> {
        let mut guard = CloseGuard::new();
        assert_eq!(guard.guard(PAGE), None);
        guard
    }

    fn ask(id: u64) -> CloseAction<&'static str> {
        CloseAction::Ask { channel: PAGE, id }
    }

    #[test]
    fn closes_before_the_page_has_registered() {
        let mut guard = CloseGuard::<&str>::new();
        assert_eq!(guard.request(), CloseAction::Close);
        assert_eq!(guard.request(), CloseAction::Close);
    }

    #[test]
    fn asks_once_until_the_request_is_handled() {
        let mut guard = guarded();
        assert_eq!(guard.request(), ask(1));
        assert_eq!(guard.request(), CloseAction::Ignore);
        guard.handled(1);
        assert_eq!(guard.request(), ask(2));
    }

    #[test]
    fn ignores_an_answer_to_another_request() {
        let mut guard = guarded();
        guard.request();
        guard.handled(1);
        guard.request();
        guard.handled(1);
        guard.handled(3);
        assert_eq!(guard.request(), CloseAction::Ignore);
        assert!(guard.overdue(2));
    }

    #[test]
    fn only_the_waiting_request_is_overdue_and_only_once() {
        let mut guard = guarded();
        assert!(!guard.overdue(0));
        guard.request();
        guard.handled(1);
        assert!(!guard.overdue(1));
        guard.request();
        assert!(!guard.overdue(1));
        assert!(guard.overdue(2));
        assert!(!guard.overdue(2));
    }

    #[test]
    fn nothing_but_dismissing_it_ends_the_native_dialog() {
        let mut guard = guarded();
        guard.request();
        assert!(guard.overdue(1));
        guard.handled(1);
        assert_eq!(guard.request(), CloseAction::Ignore);
        guard.guard(PAGE); // the page reloaded behind it
        assert_eq!(guard.request(), CloseAction::Ignore);
        guard.dismissed();
        assert_eq!(guard.request(), ask(2));
    }

    #[test]
    fn a_new_page_replaces_the_channel_and_forgets_the_waiting_request() {
        let mut guard = guarded();
        guard.request();
        assert_eq!(guard.guard("reloaded"), Some(PAGE));
        assert!(!guard.overdue(1));
        assert_eq!(
            guard.request(),
            CloseAction::Ask {
                channel: "reloaded",
                id: 2
            }
        );
    }
}
