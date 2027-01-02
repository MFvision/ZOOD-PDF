//! What the desktop shell must keep in place for the UI to reach a file.
//!
//! Every item here fails silently when it drifts: the open panel does nothing
//! at all, a dropped file does nothing, a save reports success and writes
//! nothing. That is precisely how the first desktop build shipped — it could
//! not open a single PDF — so these are pinned rather than left to review.

use std::path::{Path, PathBuf};

fn manifest() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn json(relative: &str) -> serde_json::Value {
    let path: PathBuf = manifest().join(relative);
    let text = std::fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("cannot read {}: {e}", path.display()));
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("{} is not JSON: {e}", path.display()))
}

/// `packages/ui/src/core/host-tauri.ts` invokes these; without the permission
/// the invoke is rejected and the UI shows nothing.
#[test]
fn the_capability_grants_what_the_ui_invokes() {
    let capability = json("capabilities/default.json");
    let granted: Vec<&str> = capability["permissions"]
        .as_array()
        .expect("permissions array")
        .iter()
        .map(|value| value.as_str().expect("permission string"))
        .collect();

    for needed in [
        // `pickPdfFile` / `savePdfFile`.
        "dialog:allow-open",
        "dialog:allow-save",
        // `savePdfFile` writes through the fs plugin.
        "fs:allow-write-file",
        // `core:default` carries the event permissions `onNativeFileDrop` needs.
        "core:default",
    ] {
        assert!(
            granted.contains(&needed),
            "capabilities/default.json no longer grants {needed}; the UI call that needs it \
             will fail silently"
        );
    }
}

/// With native drag-and-drop on, the webview never sees a `drop` event: the
/// host catches it and re-emits `warraq://file-drop`, which the UI listens for.
/// Turning it off would silence the listener and hand drops to the webview
/// instead — a different design, and one no test here covers.
#[test]
fn the_window_keeps_native_drag_and_drop() {
    let config = json("tauri.conf.json");
    let windows = config["app"]["windows"].as_array().expect("windows array");
    let main = windows
        .iter()
        .find(|w| w["label"] == "main")
        .expect("a window labelled main");
    assert_eq!(
        main["dragDropEnabled"], true,
        "the UI listens for the host's drop event, not the DOM one"
    );
}

/// The rasterizer has to travel inside the bundle, or an installed copy
/// quietly falls back to the pure-Rust renderer.
#[test]
fn the_macos_bundle_carries_pdfium() {
    let config = json("tauri.macos.conf.json");
    let resources = config["bundle"]["resources"]
        .as_array()
        .expect("bundle resources");
    let library = "resources/pdfium/libpdfium.dylib";
    assert!(
        resources.iter().any(|r| r == library),
        "tauri.macos.conf.json must bundle {library}"
    );
    assert!(
        Path::new(&manifest().join(library)).is_file(),
        "{library} is missing from the source tree"
    );
}

/// The one that cost the most: with `custom-protocol` off, `tauri` compiles in
/// dev mode even for a release build, the bundled app navigates to
/// `build.devUrl`, and the window comes up empty on a machine with no dev
/// server. Warraq shipped exactly that — an app that opened and could do
/// nothing at all — because the feature was never declared.
#[test]
fn the_crate_declares_custom_protocol() {
    let manifest_text = std::fs::read_to_string(manifest().join("Cargo.toml")).expect("Cargo.toml");
    assert!(
        manifest_text.contains(r#"custom-protocol = ["tauri/custom-protocol"]"#),
        "the desktop crate must declare custom-protocol, or every bundled build \
         opens an empty window pointed at the dev server"
    );
    // The pairing only matters because a dev URL exists to fall back to.
    assert!(
        json("tauri.conf.json")["build"]["devUrl"].is_string(),
        "build.devUrl is what an unfeatured build would load instead of the bundle"
    );
}

fn repo_file(relative: &str) -> String {
    let path = manifest().join("../../..").join(relative);
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("cannot read {}: {e}", path.display()))
}

/// On macOS the toolbar is the title bar: the window draws no title of its
/// own, the content runs under the title bar, and the traffic lights sit in
/// the toolbar's strip — inside the room the UI leaves for them
/// (`--traffic-lights` in styles/tokens.css).
#[test]
fn the_window_merges_its_title_bar_with_the_toolbar() {
    let config = json("tauri.conf.json");
    let main = config["app"]["windows"]
        .as_array()
        .expect("windows array")
        .iter()
        .find(|w| w["label"] == "main")
        .expect("a window labelled main")
        .clone();
    assert_eq!(
        main["titleBarStyle"], "Overlay",
        "the content must run under the title bar"
    );
    assert_eq!(
        main["hiddenTitle"], true,
        "the toolbar shows the document's title, not the window"
    );

    let x = main["trafficLightPosition"]["x"]
        .as_f64()
        .expect("trafficLightPosition.x");
    let y = main["trafficLightPosition"]["y"]
        .as_f64()
        .expect("trafficLightPosition.y");
    let tokens = repo_file("packages/ui/src/styles/tokens.css");
    let px = |name: &str| -> f64 {
        let line = tokens
            .lines()
            .find(|line| line.trim_start().starts_with(&format!("{name}:")))
            .unwrap_or_else(|| panic!("tokens.css defines {name}"));
        line.split(':')
            .nth(1)
            .unwrap()
            .trim()
            .trim_end_matches(';')
            .trim_end_matches("px")
            .parse()
            .unwrap()
    };
    // Three 14-pt buttons 20 pt apart: the last ends 54 pt after the first starts.
    assert!(
        x + 54.0 + 8.0 <= px("--traffic-lights"),
        "the toolbar leaves {} pt for traffic lights that end at {} pt",
        px("--traffic-lights"),
        x + 54.0
    );
    // Centred in the toolbar: a 14-pt button whose top is y points down.
    let toolbar = px("--toolbar-h");
    assert!(
        ((y + 7.0) - toolbar / 2.0).abs() <= 1.0,
        "the traffic lights ({y}) are not centred in the {toolbar}-pt toolbar"
    );
}

/// The toolbar drags the window — everywhere but on a control — and a double
/// click on it zooms the window, which is Tauri's drag region with the
/// permission to start a drag.
#[test]
fn the_toolbar_drags_the_window() {
    let capability = json("capabilities/default.json");
    let granted: Vec<&str> = capability["permissions"]
        .as_array()
        .expect("permissions array")
        .iter()
        .filter_map(|value| value.as_str())
        .collect();
    assert!(
        granted.contains(&"core:window:allow-start-dragging"),
        "without it a press on the toolbar moves nothing"
    );
    let toolbar = repo_file("packages/ui/src/shell/Toolbar.tsx");
    assert!(
        toolbar.contains(r#"data-tauri-drag-region="deep""#),
        "the toolbar must be a deep drag region (its controls still take clicks)"
    );
}

/// The menu bar is built from the UI's model and sends its items back: the
/// command is registered, menu events are forwarded, and both sides use the
/// same event name.
#[test]
fn the_menu_bar_reaches_the_ui() {
    let lib = std::fs::read_to_string(manifest().join("src/lib.rs")).expect("lib.rs");
    assert!(
        lib.contains("menu::set_menu"),
        "the UI's set_menu command is not registered"
    );
    assert!(
        lib.contains("on_menu_event"),
        "menu events are not forwarded to the page"
    );
    assert!(
        lib.contains(".manage(menu::MenuState"),
        "set_menu needs its state"
    );
    let host = repo_file("packages/ui/src/core/host-tauri.ts");
    assert!(
        host.contains(&format!(
            "MENU_EVENT = '{}'",
            warraq_desktop_lib::menu::MENU_EVENT
        )),
        "host-tauri.ts listens for a different menu event than menu.rs sends"
    );
}

/// The bundled UI must come from the build that strips the document's own
/// Content-Security-Policy; see `apps/web/src/csp.test.ts` for why.
#[test]
fn the_bundle_is_built_for_the_desktop_host() {
    let config = json("tauri.conf.json");
    for (key, script) in [
        ("beforeBuildCommand", "build:tauri"),
        ("beforeDevCommand", "dev:tauri"),
    ] {
        let command = config["build"][key].as_str().unwrap_or_default();
        assert!(
            command.ends_with(script),
            "{key} must run {script}, not the browser build: got {command:?}"
        );
    }
}

/// The app is ZOOD PDF in every build (محرر زود PDF in the Arabic interface).
/// Windows builds make only the NSIS installer, which is Unicode throughout.
#[test]
fn the_product_name_is_zood_pdf() {
    let config = json("tauri.conf.json");
    assert_eq!(config["productName"], "ZOOD PDF");
    assert_eq!(config["mainBinaryName"], "warraq-desktop");
    assert_eq!(config["app"]["windows"][0]["title"], "ZOOD PDF");
    let windows = json("tauri.windows.conf.json");
    assert_eq!(windows["bundle"]["targets"], serde_json::json!(["nsis"]));
}

/// The Library reaches folders through this host and nowhere else: every
/// command `packages/ui/src/core/host-tauri.ts` invokes for it has to be
/// registered, or the panel's promise rejects with "command not found" and the
/// person sees an empty list with no reason — exactly the silent failure the
/// rest of this file exists to stop.
#[test]
fn the_library_commands_the_panel_invokes_are_registered() {
    let lib = std::fs::read_to_string(manifest().join("src/lib.rs")).expect("lib.rs");
    let host = repo_file("packages/ui/src/core/host-tauri.ts");
    for command in [
        "library_scan_start",
        "library_scan_stop",
        "library_read_file",
        "library_stat",
        "library_index_path",
        "library_index_save",
        "library_index_load",
        "library_index_list",
        "library_index_delete",
        "library_watch_start",
        "library_watch_stop",
    ] {
        assert!(
            lib.contains(&format!("library::{command}")),
            "{command} is not registered in the invoke handler"
        );
        assert!(
            host.contains(&format!("'{command}'")),
            "host-tauri.ts no longer invokes {command}; the Rust side would be dead code"
        );
    }
    // The folder picker is the dialog plugin's, with `recursive` — which is
    // what puts everything under the chosen folder in the fs scope, and so
    // what lets the walk and the reads see it at all.
    assert!(
        host.contains("multiple: true, directory: true, recursive: true"),
        "pickLibraryFolders must ask for directories recursively, or nothing under them is readable"
    );
}

/// Both sides have to name the same events, or the progress and the watcher
/// are silent while the walk runs perfectly well.
#[test]
fn the_library_events_carry_the_same_names_on_both_sides() {
    let host = repo_file("packages/ui/src/core/host-tauri.ts");
    for (name, event) in [
        (
            "LIBRARY_SCAN_EVENT",
            warraq_desktop_lib::library::LIBRARY_SCAN_EVENT,
        ),
        (
            "LIBRARY_WATCH_EVENT",
            warraq_desktop_lib::library::LIBRARY_WATCH_EVENT,
        ),
    ] {
        assert!(
            host.contains(&format!("{name} = '{event}'")),
            "host-tauri.ts listens for a different {name} than library.rs sends"
        );
    }
}

/// The index is the person's own documents' text. It goes where their data
/// goes — the app's data directory — and never into a temporary folder the
/// system sweeps, or anywhere the page could name.
#[test]
fn the_index_is_written_where_the_persons_data_lives() {
    let library = std::fs::read_to_string(manifest().join("src/library.rs")).expect("library.rs");
    assert!(
        library.contains("app_data_dir()"),
        "the index must live in the app's own data directory"
    );
    assert!(
        !library.contains("temp_dir()")
            || library
                .split("mod tests")
                .next()
                .is_some_and(|before| !before.contains("temp_dir()")),
        "nothing outside the tests may put the index in a temporary folder"
    );
}

/// The recent list opens a file again only through these commands; a missing
/// one makes the home screen fall back, silently, to asking for the file.
#[test]
fn the_recent_commands_the_home_screen_invokes_are_registered() {
    let lib = std::fs::read_to_string(manifest().join("src/lib.rs")).expect("lib.rs");
    let host = repo_file("packages/ui/src/core/host-tauri.ts");
    for command in ["recent_remember", "recent_path", "recent_forget"] {
        assert!(
            lib.contains(&format!("recent::{command}")),
            "{command} is not registered in the invoke handler"
        );
        assert!(
            host.contains(&format!("'{command}'")),
            "host-tauri.ts no longer invokes {command}; the Rust side would be dead code"
        );
    }
    assert!(
        host.contains(&format!(
            "OPEN_FILE_EVENT = '{}'",
            warraq_desktop_lib::OPEN_FILE_EVENT
        )),
        "host-tauri.ts listens for a different OPEN_FILE_EVENT than lib.rs sends: a PDF \
         double-clicked while the app runs would bring the window forward and open nothing"
    );
}

/// macOS: Finder offers ZOOD for a PDF ("Open With", Get Info's "Open with",
/// a drop on the Dock icon) only when the bundle declares the PDF type; and
/// the file then arrives as `RunEvent::Opened`, which lib.rs must take — the
/// owner's Mac ignored a double-clicked PDF on both counts.
#[test]
fn macos_declares_pdf_documents_and_takes_files_finder_opens() {
    let macos = json("tauri.macos.conf.json");
    let association = &macos["bundle"]["fileAssociations"][0];
    assert_eq!(association["ext"], serde_json::json!(["pdf"]));
    assert_eq!(
        association["contentTypes"],
        serde_json::json!(["com.adobe.pdf"])
    );
    // A mime type or exported type there would declare PDF as ZOOD's own
    // type (UTExportedTypeDeclarations), which is Apple's to declare.
    assert!(association.get("mimeType").is_none());
    assert!(association.get("exportedType").is_none());
    let plist = std::fs::read_to_string(manifest().join("Info.plist")).expect("Info.plist");
    assert!(
        !plist.contains("CFBundleDocumentTypes"),
        "Info.plist must not declare document types beside tauri.macos.conf.json's"
    );
    let lib = std::fs::read_to_string(manifest().join("src/lib.rs")).expect("lib.rs");
    assert!(
        lib.contains("tauri::RunEvent::Opened { urls }")
            && lib.contains("opened_from_finder(app, urls)"),
        "lib.rs no longer takes the files Finder opens"
    );
}

/// Windows comes without Microsoft's C++ runtime, and the program asks for it
/// as it starts: without it ZOOD did not open, and a file of that name beside
/// a PDF was run in its place (row L172). The app brings it, beside the
/// program, and Windows is told to look nowhere but there and in its own
/// folder. That it works is tried on Windows by `scripts/ci/alone-check.ps1`,
/// which every build that makes an installer runs.
#[test]
fn windows_gets_the_cpp_runtime_with_the_app() {
    let windows = json("tauri.windows.conf.json");
    let resources = &windows["bundle"]["resources"];
    assert_eq!(
        resources["resources/windows/runtime/*.dll"],
        serde_json::json!(""),
        "the C++ runtime is no longer put beside the program"
    );
    let build = std::fs::read_to_string(manifest().join("build.rs")).expect("build.rs");
    for part in [
        "msvcp140.dll",
        "msvcp140_1.dll",
        "vcruntime140.dll",
        "vcruntime140_1.dll",
        "rustc-link-arg-bins=/DEPENDENTLOADFLAG:0xA00",
    ] {
        assert!(build.contains(part), "build.rs no longer has {part}");
    }
    for workflow in ["ci.yml", "desktop-release.yml", "desktop-windows.yml"] {
        let text =
            std::fs::read_to_string(manifest().join("../../../.github/workflows").join(workflow))
                .expect(workflow);
        assert!(
            text.contains("scripts/ci/alone-check.ps1"),
            "{workflow} no longer tries the app without the C++ runtime"
        );
    }
}

/// Windows: a .pdf is associated with the app, under the file class whose
/// icon the installer hook replaces with the document icon it installs.
#[test]
fn windows_gives_pdf_files_the_document_icon() {
    let windows = json("tauri.windows.conf.json");
    let bundle = &windows["bundle"];
    let association = &bundle["fileAssociations"][0];
    assert_eq!(association["ext"], serde_json::json!(["pdf"]));
    let class = association["name"].as_str().expect("file class name");

    // The Windows file replaces the resources list as a whole: PDFium's
    // notices must stay in it beside the icon.
    let resources = bundle["resources"].as_object().expect("resources");
    for needed in [
        "resources/pdfium/LICENSE",
        "resources/windows/pdf-document.ico",
    ] {
        // Under the same path as in the tree: the hooks name it there.
        assert_eq!(
            resources.get(needed).and_then(|to| to.as_str()),
            Some(needed),
            "tauri.windows.conf.json no longer bundles {needed}"
        );
    }
    assert!(manifest()
        .join("resources/windows/pdf-document.ico")
        .is_file());

    let hooks_path = bundle["windows"]["nsis"]["installerHooks"]
        .as_str()
        .expect("installerHooks");
    let hooks = std::fs::read_to_string(manifest().join(hooks_path)).expect("hooks.nsh");
    assert!(
        hooks.contains(&format!(
            "Software\\Classes\\{class}\\DefaultIcon\" \"\" \"$INSTDIR\\resources\\windows\\pdf-document.ico\""
        )),
        "the installer hook must set {class}'s icon to the installed document icon"
    );
}

/// Tauri 2.11's installer registers the open command with the program's path
/// bare, `C:\...\Local\ZOOD PDF\warraq-desktop.exe "%1"`. Windows tries such
/// a path word by word, so a program called `ZOOD.exe` in the folder above
/// would be started for every PDF instead of the app. The hook that runs
/// after Tauri's own lines writes the command again, with quotes.
#[test]
fn windows_opens_pdf_files_with_the_programs_path_in_quotes() {
    let bundle = &json("tauri.windows.conf.json")["bundle"];
    let class = bundle["fileAssociations"][0]["name"]
        .as_str()
        .expect("file class name");
    let program = json("tauri.conf.json")["mainBinaryName"]
        .as_str()
        .expect("mainBinaryName")
        .to_owned();
    let hooks = repo_file("apps/desktop/src-tauri/windows/hooks.nsh");
    let after = hooks
        .split_once("!macro NSIS_HOOK_POSTINSTALL")
        .and_then(|(_, rest)| rest.split_once("!macroend"))
        .expect("the hook after the installation")
        .0;
    let wanted = format!(
        r#"WriteRegStr SHCTX "Software\Classes\{class}\shell\open\command" "" '"$INSTDIR\{program}.exe" "%1"'"#
    );
    assert!(
        after.lines().any(|line| line.trim() == wanted),
        "the installer hook must write the open command with quotes: {wanted}"
    );
}

/// Updates (docs/updates.md): the apps read the stable channel only, never the
/// test builds' releases, and install only what the project's key signed. The
/// update files are made by the release workflow alone, so a test build never
/// needs the private key.
#[test]
fn updates_come_signed_from_the_stable_channel() {
    let config = json("tauri.conf.json");
    let updater = &config["plugins"]["updater"];
    assert_eq!(
        updater["endpoints"],
        serde_json::json!([
            "https://github.com/MFvision/ZOOD-PDF-downloads/releases/download/updates-stable/latest.json"
        ]),
        "the updater must read the stable channel, which only the release workflow changes"
    );
    assert!(
        updater["pubkey"]
            .as_str()
            .is_some_and(|key| key.len() > 100),
        "the updater has no public key: it would refuse every update"
    );
    assert!(
        config["bundle"]["createUpdaterArtifacts"].is_null(),
        "update files belong to desktop-release.yml; here every test build would need the key"
    );

    let lib = std::fs::read_to_string(manifest().join("src/lib.rs")).expect("lib.rs");
    let ui = repo_file("packages/ui/src/updates/updates.ts");
    for command in ["update_check", "update_install"] {
        assert!(
            lib.contains(&format!("updates::{command}")),
            "{command} is not registered in the invoke handler"
        );
        assert!(
            ui.contains(&format!("'{command}'")),
            "updates.ts no longer invokes {command}"
        );
    }
    assert!(
        ui.contains(&format!(
            "'{}'",
            warraq_desktop_lib::updates::PROGRESS_EVENT
        )),
        "updates.ts listens for a different progress event than updates.rs sends"
    );
    let workflow = repo_file(".github/workflows/desktop-release.yml");
    for platform in ["windows-x86_64", "darwin-aarch64"] {
        assert!(
            workflow.contains(platform),
            "desktop-release.yml no longer writes the {platform} update"
        );
    }
}

/// A pointer drawn away from the real one came back once, because a drop
/// window converted positions its own way (`docs/testing/regressions.md`,
/// entry 1). Every conversion between the system's units, Tauri's and a
/// page's is in `src/geometry.rs`, tested at every scale; the windows that
/// take drops only call it.
#[test]
fn the_drop_windows_convert_positions_in_one_place_only() {
    for file in [
        "lib.rs",
        "sort.rs",
        "ring.rs",
        "shelf.rs",
        "arrival.rs",
        "putaway.rs",
        "quick.rs",
    ] {
        let source = repo_file(&format!("apps/desktop/src-tauri/src/{file}"));
        for own in [
            ".to_logical",
            ".to_physical",
            "PhysicalPosition::new",
            "LogicalPosition::new",
            "PhysicalSize::new",
        ] {
            assert!(
                !source.contains(own),
                "{file} converts or places with `{own}` itself: use src/geometry.rs"
            );
        }
        // A monitor's scale is read for `geometry.rs` alone (arrival.rs hands it over).
        if file != "arrival.rs" {
            assert!(
                !source.contains("scale_factor()"),
                "{file} reads a scale factor itself: use src/geometry.rs"
            );
        }
    }
    // The windows placed on a screen by themselves (2026-12-21): the bubble
    // and a new document window wholly, Ask ZOOD's island and glow for their
    // places (the island's height is its page's to set, in its own points).
    for (file, banned) in [
        (
            "presence.rs",
            &[
                "PhysicalPosition::new",
                "LogicalPosition::new",
                "PhysicalSize::new",
                "LogicalSize::new",
                "scale_factor()",
            ][..],
        ),
        (
            "doc_window.rs",
            &[
                "PhysicalPosition::new",
                "LogicalPosition::new",
                "scale_factor()",
            ][..],
        ),
        (
            "ask/mod.rs",
            &[
                "PhysicalPosition::new",
                "LogicalPosition::new",
                "PhysicalSize::new",
            ][..],
        ),
        ("ring.rs", &["LogicalSize::new"][..]),
    ] {
        let source = repo_file(&format!("apps/desktop/src-tauri/src/{file}"));
        for own in banned {
            assert!(
                !source.contains(own),
                "{file} places a window with `{own}` itself: with screens of two scales it \
                 lands in the wrong place; use src/geometry.rs"
            );
        }
    }
    // Each drag position a window is told about comes from the one function.
    let lib = repo_file("apps/desktop/src-tauri/src/lib.rs");
    assert_eq!(
        lib.matches("geometry::drag_point(window, position)")
            .count(),
        5,
        "the ring, the drop panel and the main window's over, enter and drop"
    );
    // And the page is told the scale used, to hold against its own.
    for (file, field) in [
        ("lib.rs", "pub scale: f64"),
        ("sort.rs", "scale: at.scale"),
        ("ring.rs", "scale: at.scale"),
    ] {
        assert!(
            repo_file(&format!("apps/desktop/src-tauri/src/{file}")).contains(field),
            "{file} no longer sends the scale with a position"
        );
    }
}

/// A quick tool that asks shows the document in its window
/// (`packages/ui/src/quick/QuickPages.tsx`), and that window opens with room
/// for its pages. The host keeps a list of its own: a tool that starts to ask
/// and is not on it would show its pages in the small window.
#[test]
fn the_quick_tools_that_show_a_document_open_the_larger_window() {
    let plan = repo_file("packages/ui/src/quick/plan.ts");
    let asking: Vec<&str> = plan
        .lines()
        .filter(|line| line.contains("mode: 'ask'"))
        .filter_map(|line| line.split("id: '").nth(1)?.split('\'').next())
        .collect();
    assert!(
        !asking.is_empty(),
        "plan.ts no longer says which quick tools ask"
    );
    assert_eq!(asking, warraq_desktop_lib::quick::PAGE_TOOLS);
}

/// macOS: the bundle says it opens PDFs, in words the bundler pinned here
/// understands. Without the document type Finder never offers the app for a
/// PDF.
#[test]
fn the_mac_bundle_offers_itself_for_pdf_files() {
    let mac = json("tauri.macos.conf.json");
    let associations = mac["bundle"]["fileAssociations"].clone();
    // The bundler's own reading of it: an unknown key is an error there too.
    let read: Vec<tauri::utils::config::FileAssociation> =
        serde_json::from_value(associations).expect("fileAssociations as the bundler reads them");
    let pdf = read
        .iter()
        .find(|one| one.ext.iter().any(|ext| ext.0 == "pdf"))
        .expect("an association for pdf");
    assert_eq!(
        pdf.content_types.as_deref(),
        Some(&["com.adobe.pdf".to_string()][..]),
        "the system's own type for PDFs"
    );
    assert_eq!(pdf.role, tauri::utils::config::BundleTypeRole::Editor);
    // As 0.4.45 shipped it. The app the person chose for PDFs (Get Info,
    // "Change All") stays their choice at any rank; "Owner" would claim the
    // type itself, which is Apple's.
    assert_eq!(
        pdf.rank,
        tauri::utils::config::HandlerRank::Default,
        "the rank the released app declares"
    );
    // No type of its own is declared: PDF is the system's.
    assert!(pdf.exported_type.is_none());
}

/// A file opened from outside reaches the open queue on both systems, and
/// the checks that prove it on real machines stay wired and stay strict
/// (`docs/testing/regressions.md`, entries 2 and 3).
#[test]
fn files_opened_from_outside_are_heard_and_checked_on_real_machines() {
    let lib = repo_file("apps/desktop/src-tauri/src/lib.rs");
    // macOS names a double-clicked file in this event, never in the arguments.
    assert!(
        lib.contains("tauri::RunEvent::Opened { urls }")
            && lib.contains("opened_from_finder(app, urls)"),
        "lib.rs no longer listens for the files macOS asks the app to open"
    );
    // Before setup the files only wait; setup lets them be read and shows
    // the editor for them.
    assert!(
        lib.contains("if !EARLY.is_ready() {") && lib.contains("queue.waiting_paths()"),
        "files macOS names before setup has run would be lost"
    );
    // On Windows the other starts of several PDFs chosen together wait too,
    // and the main window has one maker: two were made (L176, 2027-01-01).
    assert!(
        lib.contains("= EARLY.keep((args, cwd)) else {")
            && lib.contains("in EARLY.ready() {")
            && lib.contains("let turn = starting::turn();")
            && lib.contains("turn.over();"),
        "a start that comes while this one is starting would make a window of its own"
    );
    let quick = repo_file("apps/desktop/src-tauri/src/quick.rs");
    assert!(quick.contains("MAKING.once("));
    // A background launch with a file shows the editor.
    assert!(lib.contains("open_queue::editor_at_start(hidden, waiting.len())"));

    // The words the checks wait for are the words the app says.
    let context = repo_file("packages/ui/src/state/AppContext.tsx");
    let check = repo_file("packages/ui/src/state/openSaveCheck.ts");
    assert!(context.contains("uiLog(`outside: ${request.name} opened in front`)"));
    assert!(check.contains("uiLog(`selfcheck open-save: ${words}`)"));
    assert!(check.contains("say('passed')") && check.contains("say(`failed "));
    assert!(lib.contains("strip_prefix(\"open-save:\")"));
    for script in ["scripts/ci/open-check.ps1", "scripts/ci/open-check.sh"] {
        let source = repo_file(script);
        for said in [
            "ui: outside: $1 opened in front",
            "ui: selfcheck open-save: passed",
            "WARRAQ_DEBUG_LOG",
            "open-save:",
        ] {
            // PowerShell names the file `$name` where the shell says `$1`.
            let said = if script.ends_with(".ps1") {
                said.replace("$1", "$name")
            } else {
                said.to_string()
            };
            assert!(
                source.contains(&said),
                "{script} no longer waits for `{said}`"
            );
        }
    }
    let windows = repo_file("scripts/ci/open-check.ps1");
    assert!(
        windows.contains("$FileClass = 'ZoodPDF.Document'"),
        "the check opens files through the class the installer registers"
    );
    assert_eq!(
        json("tauri.windows.conf.json")["bundle"]["fileAssociations"][0]["name"],
        "ZoodPDF.Document"
    );

    // The host's own lines, and the viewer's. The two checks were written
    // beside another version of this host and joined to this one unread:
    // the Mac one waited for "opened by the system", which this host says
    // as "finder opened", and both waited for the saved file to be "opened
    // in front", which is only said of a file that came from outside. Each
    // would have failed a correct app on its first run (found on
    // 2026-12-26 by running both against a stand-in that says these lines).
    let mac = repo_file("scripts/ci/open-check.sh");
    let viewer = repo_file("packages/ui/src/embed/EmbedViewer.tsx");
    for (said, by_host, waited_for, by) in [
        (
            "command line files = {startup:?}",
            &lib,
            "'command line files = ['",
            &windows,
        ),
        (
            "second launch files = {files:?}",
            &lib,
            "'second launch files = ['",
            &windows,
        ),
        (
            "finder opened = {files:?}",
            &lib,
            "\"finder opened = [\"",
            &mac,
        ),
    ] {
        assert!(by_host.contains(said), "the host no longer says `{said}`");
        assert!(
            by.contains(waited_for),
            "a check no longer waits for {waited_for}"
        );
    }
    assert!(viewer.contains("uiLog(`embedpdf opened ${currentName}`)"));
    for (script, source) in [("open-check.ps1", &windows), ("open-check.sh", &mac)] {
        for drawn in [
            "ui: embedpdf opened first report",
            "ui: embedpdf opened saved by the check",
        ] {
            assert!(
                source.contains(drawn),
                "{script} no longer waits for `{drawn}`"
            );
        }
        assert!(
            !source.contains("'saved by the check.pdf')"),
            "{script} waits for the saved file to be opened in front, which the app says only \
             of a file from outside"
        );
    }
    // The Mac check asks the bundle for the rank the configuration declares.
    let rank = json("tauri.macos.conf.json")["bundle"]["fileAssociations"][0]["rank"]
        .as_str()
        .expect("a rank")
        .to_string();
    assert!(
        mac.contains(&format!("'\"LSHandlerRank\" *: *\"{rank}\"'")),
        "open-check.sh no longer looks for the rank tauri.macos.conf.json declares ({rank})"
    );
    // The installer (Tauri's own template) registers the program without
    // quotes, in a folder named after the product, and the name has a space
    // in it: read up to the first space, the program was `...\Local\ZOOD`,
    // and every step after it watched for a program that is not there.
    assert!(json("tauri.conf.json")["productName"]
        .as_str()
        .is_some_and(|name| name.contains(' ')));
    assert!(
        windows.contains(r"if ($command -match '^(.+?\.exe)(?=\s|$)') { return $Matches[1] }")
            && windows.contains("$exe = ProgramOf $command"),
        "open-check.ps1 no longer reads whole a program registered without quotes"
    );
    // The dry run of both checks on Linux (scripts/ci/dry-run) is worth its
    // name only while its stand-in app says what the app says, and while
    // every pull request runs it.
    let stand_in = repo_file("scripts/ci/dry-run/stand-in-app.sh");
    for said in [
        "command line files = ",
        "second launch files = ",
        "finder opened = ",
        "ui: outside: $name opened in front",
        "ui: embedpdf opened $name",
        "ui: selfcheck open-save: passed",
    ] {
        assert!(
            stand_in.contains(said),
            "the stand-in app no longer says `{said}`"
        );
    }
    assert!(
        repo_file(".github/workflows/ci.yml").contains("run: scripts/ci/dry-run/open-checks.sh"),
        "ci.yml no longer tries the open checks against the stand-in app"
    );

    // Wired where an installer is built, and never allowed to fail quietly.
    // Every pull request builds one (ci.yml): the double-click that did not
    // open was fixed once and came back with an update.
    for (workflow, scripts) in [
        (
            ".github/workflows/ci.yml",
            &["./scripts/ci/open-check.ps1", "./scripts/ci/open-check.sh"][..],
        ),
        (
            ".github/workflows/desktop-release.yml",
            &["./scripts/ci/open-check.ps1", "./scripts/ci/open-check.sh"][..],
        ),
        (
            ".github/workflows/desktop-windows.yml",
            &["./scripts/ci/open-check.ps1"][..],
        ),
    ] {
        let source = repo_file(workflow);
        for script in scripts {
            let at = source
                .find(script)
                .unwrap_or_else(|| panic!("{workflow} no longer runs {script}"));
            // The step it is in: from its `- name:` to the line that runs it.
            let step = &source[source[..at].rfind("      - name:").expect("a step")..at];
            assert!(
                !step.contains("continue-on-error"),
                "{workflow}: the step that runs {script} may not carry on after a failure"
            );
            // A GitHub machine comes with Edge chosen for .pdf, so without
            // this only "Open with" is tried and never the double-click, the
            // one thing the owner reported (2026-12-31).
            let line = source[at..].lines().next().unwrap_or_default();
            assert!(
                !script.ends_with(".ps1") || line.contains("-TakeBackChoice"),
                "{workflow}: the Windows check no longer tries a real double-click"
            );
        }
    }
}
