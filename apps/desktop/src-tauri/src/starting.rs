//! A start of ZOOD that arrives while this copy is still starting.
//!
//! Explorer starts the app once for each PDF chosen together. The first start
//! is the app; each of the others hands its file to it and ends
//! (tauri-plugin-single-instance). With ZOOD closed they come a few
//! milliseconds apart, while the first is still setting itself up, and its
//! window takes a few tenths of a second to make. Windows lets a message in
//! while it is being made, so the second file found no window yet and made
//! another one: two main windows, one with every file, the other empty or with
//! last time's tabs (the installed app on GitHub's Windows, 2027-01-01: the
//! second file was missing in 4 of 10 such starts).
//!
//! Three rules keep it to one window: what comes early waits (`Early`), a
//! window is made by one caller at a time (`Making`), and on Windows two starts
//! take turns until each is the app or has handed over (`turn`).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};

/// Most starts kept while this copy starts. Each names a file or a few, and
/// the queue they go to (`open_queue.rs`) keeps 64.
pub const MAX_EARLY: usize = 256;

/// What arrived before the app was ready for it, oldest first.
pub struct Early<T>(Mutex<Option<Vec<T>>>);

impl<T> Early<T> {
    pub const fn new() -> Self {
        Self(Mutex::new(Some(Vec::new())))
    }

    fn kept(&self) -> MutexGuard<'_, Option<Vec<T>>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Gives `one` back when the app is ready for it; keeps it otherwise.
    pub fn keep(&self, one: T) -> Option<T> {
        match self.kept().as_mut() {
            None => Some(one),
            Some(early) => {
                if early.len() < MAX_EARLY {
                    early.push(one);
                }
                None
            }
        }
    }

    /// The app is ready: what was kept, once. Nothing is kept from now on.
    pub fn ready(&self) -> Vec<T> {
        self.kept().take().unwrap_or_default()
    }

    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub fn is_ready(&self) -> bool {
        self.kept().is_none()
    }
}

/// Held while a window is being made, so that nobody makes a second.
pub struct Making(AtomicBool);

struct Busy<'a>(&'a AtomicBool);

impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// What came of asking for a window.
#[derive(Debug, PartialEq, Eq)]
pub enum Asked<W> {
    /// It is there, from before or made just now.
    There(W),
    /// Another caller is making it.
    Coming,
    /// It could not be made.
    Failed,
}

impl Making {
    pub const fn new() -> Self {
        Self(AtomicBool::new(false))
    }

    /// The window `there` finds, or the one `make` makes. Tauri looks for a
    /// window of that name before it makes one and writes it down after, so
    /// two callers at once both made theirs. A caller that comes meanwhile is
    /// not made to wait: it may be on the thread the maker needs.
    pub fn once<W>(
        &self,
        there: impl Fn() -> Option<W>,
        make: impl FnOnce() -> Option<W>,
    ) -> Asked<W> {
        if let Some(window) = there() {
            return Asked::There(window);
        }
        if self.0.swap(true, Ordering::SeqCst) {
            return Asked::Coming;
        }
        let _busy = Busy(&self.0);
        // Again: it may have been finished between the two lines above.
        there().or_else(make).map_or(Asked::Failed, Asked::There)
    }
}

/// This start's turn. A start that finds another one's mark but not yet the
/// window it listens with goes on as a second whole ZOOD (the plugin, 2.4.5):
/// with turns, the one before has made that window or is gone.
pub struct Turn(#[cfg(windows)] isize);

/// Longest wait for the start before this one, in milliseconds. After it this
/// one goes on: a file opened late is better than one that never opens.
#[cfg(windows)]
const LONGEST: u32 = 10_000;

#[cfg(windows)]
pub fn turn() -> Turn {
    use windows_sys::Win32::System::Threading::{CreateMutexW, WaitForSingleObject};
    let name: Vec<u16> = "app.warraq.desktop-turn\0".encode_utf16().collect();
    // SAFETY: `name` ends in a zero and outlives the call; the handle is
    // checked before it is used and closed once, in `over`.
    unsafe {
        let mark = CreateMutexW(std::ptr::null(), 0, name.as_ptr());
        if !mark.is_null() {
            // A start that ended in its turn leaves it to the next one.
            WaitForSingleObject(mark, LONGEST);
        }
        Turn(mark as isize)
    }
}

#[cfg(not(windows))]
pub fn turn() -> Turn {
    Turn()
}

impl Turn {
    /// The next start may go on. On the thread that took the turn.
    pub fn over(self) {
        #[cfg(windows)]
        {
            use windows_sys::Win32::Foundation::CloseHandle;
            use windows_sys::Win32::System::Threading::ReleaseMutex;
            if self.0 != 0 {
                // SAFETY: the handle `turn` was given, closed only here.
                unsafe {
                    ReleaseMutex(self.0 as _);
                    CloseHandle(self.0 as _);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Barrier;
    use std::time::Duration;

    #[test]
    fn what_comes_early_waits_and_comes_once_in_order() {
        let early = Early::new();
        assert_eq!(early.keep("one"), None);
        assert_eq!(early.keep("two"), None);
        assert!(!early.is_ready());
        assert_eq!(early.ready(), ["one", "two"]);
        assert!(early.is_ready());
        // From now on each is the caller's own to deal with.
        assert_eq!(early.keep("three"), Some("three"));
        assert!(early.ready().is_empty());
    }

    #[test]
    fn what_comes_early_does_not_grow_without_end() {
        let early = Early::new();
        for n in 0..MAX_EARLY + 50 {
            assert_eq!(early.keep(n), None);
        }
        assert_eq!(early.ready().len(), MAX_EARLY);
    }

    /// Explorer with three files while ZOOD waits by the clock: three callers
    /// on threads of their own, and no window yet.
    #[test]
    fn one_window_is_made_however_many_ask_at_once() {
        let windows = Mutex::new(Vec::new());
        let making = Making::new();
        let start = Barrier::new(8);
        std::thread::scope(|scope| {
            for n in 0..8 {
                let (windows, making, start) = (&windows, &making, &start);
                scope.spawn(move || {
                    start.wait();
                    let there = || windows.lock().unwrap().first().copied();
                    let asked = making.once(there, || {
                        // As Tauri does it: written down once it is made.
                        std::thread::sleep(Duration::from_millis(50));
                        windows.lock().unwrap().push(n);
                        Some(n)
                    });
                    assert_ne!(asked, Asked::Failed);
                });
            }
        });
        assert_eq!(windows.lock().unwrap().len(), 1);
    }

    /// Windows lets a message in while the window is being made, on the same
    /// thread: the caller inside must come back at once.
    #[test]
    fn asking_from_inside_the_making_neither_waits_nor_makes_another() {
        let making = Making::new();
        let asked = making.once(
            || None,
            || {
                let inside = making.once(|| None, || Some("another"));
                assert_eq!(inside, Asked::Coming);
                Some("the window")
            },
        );
        assert_eq!(asked, Asked::There("the window"));
    }

    #[test]
    fn a_window_that_failed_or_was_closed_can_be_made_again() {
        let making = Making::new();
        assert_eq!(making.once(|| None::<u8>, || None), Asked::Failed);
        assert_eq!(making.once(|| None, || Some(1)), Asked::There(1));
        assert_eq!(making.once(|| None, || Some(2)), Asked::There(2));
    }
}
