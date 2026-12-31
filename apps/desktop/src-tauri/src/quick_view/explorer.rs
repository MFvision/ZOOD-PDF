//! What Quick View asks of File Explorer on Windows: does its list of files
//! have the keyboard, and which files are selected there.
//!
//! The selection is read through the Shell's own interfaces, in this
//! process (a few milliseconds), so the window can follow the arrow keys.
//! Windows 11 keeps several tabs in one window: the tab in front is the
//! one asked. Where that cannot be read, the way the ring's shortcut has
//! always read it (`ring::selected_files`, half a second) is used instead.
use std::path::PathBuf;

use windows_sys::Win32::Foundation::{HWND, RECT};
use windows_sys::Win32::System::Threading::GetCurrentProcessId;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetClassNameW, GetForegroundWindow, GetGUIThreadInfo, GetParent, GetWindowRect,
    GetWindowThreadProcessId, GUITHREADINFO,
};

/// The most files of a selection that are looked at.
const MAX_SELECTED: usize = 500;

/// Which window is in front, for the watcher.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Front {
    /// A File Explorer window.
    Folder(isize),
    /// The desktop.
    Desktop(isize),
    /// One of ZOOD's own windows, or no window at all for a moment (while
    /// windows change places): nothing to do.
    Ours,
    Other,
}

fn class_of(window: HWND) -> String {
    if window.is_null() {
        return String::new();
    }
    let mut buffer = [0u16; 64];
    // SAFETY: a class name written into a buffer of the length given.
    let length = unsafe { GetClassNameW(window, buffer.as_mut_ptr(), 64) };
    String::from_utf16_lossy(&buffer[..length.clamp(0, 64) as usize])
}

/// What kind of window `class` is, by its class name.
pub fn kind_of(class: &str) -> Option<bool> {
    match class {
        "CabinetWClass" | "ExploreWClass" => Some(false),
        "Progman" | "WorkerW" => Some(true),
        _ => None,
    }
}

/// The window in front now.
pub fn front() -> Front {
    // SAFETY: no arguments; a handle or null.
    let window = unsafe { GetForegroundWindow() };
    if window.is_null() {
        return Front::Ours;
    }
    match kind_of(&class_of(window)) {
        Some(false) => Front::Folder(window as isize),
        Some(true) => Front::Desktop(window as isize),
        None => {
            let mut process = 0u32;
            // SAFETY: writes the window's process id into `process`.
            unsafe { GetWindowThreadProcessId(window, &mut process) };
            // SAFETY: no arguments.
            if process == unsafe { GetCurrentProcessId() } {
                Front::Ours
            } else {
                Front::Other
            }
        }
    }
}

/// Does the control with the keyboard hold the files? `focus` and `parent`
/// are the class names of that control and of the one it sits in; `caret`
/// says a text cursor is blinking. The list of files is a `DirectUIHWND`
/// (or, on the desktop and in old views, a `SysListView32`) inside
/// `SHELLDLL_DefView`. The search box, the address bar and a name being
/// changed are other controls, and there Space is a space.
pub fn is_file_list(focus: &str, parent: &str, caret: bool) -> bool {
    !caret && parent == "SHELLDLL_DefView" && matches!(focus, "DirectUIHWND" | "SysListView32")
}

/// Is the keyboard in the list of files of `window` (File Explorer or the
/// desktop)? Also gives the class names it found, for the log.
pub fn in_file_list(window: isize) -> (bool, String) {
    let window = window as HWND;
    // SAFETY: the thread of a window handle; null is answered with 0.
    let thread = unsafe { GetWindowThreadProcessId(window, std::ptr::null_mut()) };
    if thread == 0 {
        return (false, "no thread".into());
    }
    // SAFETY: all zeroes is a valid GUITHREADINFO; its size is set below.
    let mut info: GUITHREADINFO = unsafe { std::mem::zeroed() };
    info.cbSize = std::mem::size_of::<GUITHREADINFO>() as u32;
    // SAFETY: fills `info`, whose size is given in it.
    if unsafe { GetGUIThreadInfo(thread, &mut info) } == 0 {
        return (false, "no focus".into());
    }
    let focus = class_of(info.hwndFocus);
    let parent = if info.hwndFocus.is_null() {
        String::new()
    } else {
        // SAFETY: the parent of a live window handle, or null.
        class_of(unsafe { GetParent(info.hwndFocus) })
    };
    let caret = !info.hwndCaret.is_null();
    (
        is_file_list(&focus, &parent, caret),
        format!(
            "\"{focus}\" in \"{parent}\"{}",
            if caret { ", typing" } else { "" }
        ),
    )
}

/// The middle of `window`, in real pixels: the preview opens on its screen.
pub fn middle(window: isize) -> Option<(f64, f64)> {
    let mut rect = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    // SAFETY: writes the window's rectangle into `rect`.
    (unsafe { GetWindowRect(window as HWND, &mut rect) } != 0).then(|| {
        (
            f64::from(rect.left) / 2.0 + f64::from(rect.right) / 2.0,
            f64::from(rect.top) / 2.0 + f64::from(rect.bottom) / 2.0,
        )
    })
}

/// The files selected in the File Explorer window `front` (in the tab in
/// front, where it has tabs), or on the desktop.
pub fn selected(front: isize, desktop: bool) -> Vec<PathBuf> {
    match shell::selected(front, desktop) {
        Ok(files) => files,
        Err(e) => {
            crate::ring::log(&format!(
                "quick view: the selection could not be read directly ({e}); asking the slow way"
            ));
            if desktop {
                Vec::new()
            } else {
                crate::ring::selected_files_of(front)
            }
        }
    }
}

mod shell {
    use std::path::PathBuf;

    use windows::core::Interface;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, IServiceProvider,
        CLSCTX_LOCAL_SERVER, COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::System::Variant::VARIANT;
    use windows::Win32::UI::Shell::{
        IFolderView, IShellBrowser, IShellItemArray, IShellWindows, SID_STopLevelBrowser,
        ShellWindows, SIGDN_FILESYSPATH, SVGIO_SELECTION, SWC_DESKTOP, SWFO_NEEDDISPATCH,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{FindWindowExW, GetAncestor, GA_ROOT};

    use super::MAX_SELECTED;

    /// More windows and tabs than anyone has open; a bound on the loop.
    const MAX_WINDOWS: i32 = 400;

    pub fn selected(front: isize, desktop: bool) -> Result<Vec<PathBuf>, String> {
        // SAFETY: plain COM calls on this thread, every result checked.
        unsafe {
            // Already initialised on this thread is fine.
            let joined = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
            let found = read(HWND(front as *mut core::ffi::c_void), desktop);
            if joined {
                CoUninitialize();
            }
            found.map_err(|e| e.to_string())
        }
    }

    unsafe fn read(front: HWND, desktop: bool) -> windows::core::Result<Vec<PathBuf>> {
        let windows: IShellWindows = CoCreateInstance(&ShellWindows, None, CLSCTX_LOCAL_SERVER)?;
        let browser = if desktop {
            let mut handle = 0i32;
            let found = windows.FindWindowSW(
                &VARIANT::from(0i32),
                &VARIANT::default(),
                SWC_DESKTOP,
                &mut handle,
                SWFO_NEEDDISPATCH,
            )?;
            Some(browser_of(&found.cast()?)?)
        } else {
            // The tab in front is the first of the window's tab windows.
            let class: Vec<u16> = "ShellTabWindowClass\0".encode_utf16().collect();
            let tab = FindWindowExW(
                front.0,
                std::ptr::null_mut(),
                class.as_ptr(),
                std::ptr::null(),
            );
            let mut first = None;
            let mut exact = None;
            for index in 0..windows.Count()?.min(MAX_WINDOWS) {
                let Ok(item) = windows.Item(&VARIANT::from(index)) else {
                    continue;
                };
                let Ok(provider) = item.cast::<IServiceProvider>() else {
                    continue;
                };
                let Ok(browser) = browser_of(&provider) else {
                    continue;
                };
                let Ok(window) = browser.GetWindow() else {
                    continue;
                };
                if window != front && GetAncestor(window.0, GA_ROOT) != front.0 {
                    continue;
                }
                if !tab.is_null() && window.0 == tab {
                    exact = Some(browser);
                    break;
                }
                first.get_or_insert(browser);
            }
            exact.or(first)
        };
        let Some(browser) = browser else {
            return Ok(Vec::new());
        };
        let view: IFolderView = browser.QueryActiveShellView()?.cast()?;
        // With nothing selected this is refused: that is an empty selection.
        let Ok(items) = view.Items::<IShellItemArray>(SVGIO_SELECTION) else {
            return Ok(Vec::new());
        };
        let mut files = Vec::new();
        for index in 0..items.GetCount()?.min(MAX_SELECTED as u32) {
            let Ok(item) = items.GetItemAt(index) else {
                continue;
            };
            // Things that are no file (This PC, a zip's inside) have no path.
            let Ok(name) = item.GetDisplayName(SIGDN_FILESYSPATH) else {
                continue;
            };
            let path = name.to_string().ok().map(PathBuf::from);
            CoTaskMemFree(Some(name.0 as *const core::ffi::c_void));
            if let Some(path) = path.filter(|p| p.is_absolute()) {
                files.push(path);
            }
        }
        Ok(files)
    }

    unsafe fn browser_of(provider: &IServiceProvider) -> windows::core::Result<IShellBrowser> {
        provider.QueryService(&SID_STopLevelBrowser)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn space_counts_only_in_the_list_of_files() {
        // Windows 11 and 10: the list; the desktop's icons.
        assert!(is_file_list("DirectUIHWND", "SHELLDLL_DefView", false));
        assert!(is_file_list("SysListView32", "SHELLDLL_DefView", false));
        // A name being changed, the address bar, the search box, the tree.
        assert!(!is_file_list("Edit", "DirectUIHWND", true));
        assert!(!is_file_list("Edit", "SHELLDLL_DefView", false));
        assert!(!is_file_list("DirectUIHWND", "SHELLDLL_DefView", true));
        assert!(!is_file_list(
            "SysTreeView32",
            "NamespaceTreeControl",
            false
        ));
        assert!(!is_file_list(
            "Microsoft.UI.Content.DesktopChildSiteBridge",
            "CabinetWClass",
            false
        ));
        assert!(!is_file_list("", "", false));
    }

    #[test]
    fn file_explorer_and_the_desktop_are_told_from_other_windows() {
        assert_eq!(kind_of("CabinetWClass"), Some(false));
        assert_eq!(kind_of("Progman"), Some(true));
        assert_eq!(kind_of("WorkerW"), Some(true));
        assert_eq!(kind_of("Chrome_WidgetWin_1"), None);
    }
}
