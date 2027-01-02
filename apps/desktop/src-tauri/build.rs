fn main() {
    // Google's installed-app secret is read at compile time (src/cloud.rs).
    println!("cargo:rerun-if-env-changed=WARRAQ_GOOGLE_CLIENT_SECRET");
    link_clang_runtime();
    bring_the_cpp_runtime();
    tauri_build::build()
}

/// The libraries of Microsoft's C++ runtime the Windows app needs. The first
/// two are asked for by the program itself (ONNX Runtime and llama.cpp are
/// C++, and ONNX Runtime comes ready built for the shared runtime, so it
/// cannot be linked in); the others by those two.
const CPP_RUNTIME: [&str; 4] = [
    "msvcp140.dll",
    "msvcp140_1.dll",
    "vcruntime140.dll",
    "vcruntime140_1.dll",
];

/// Windows: the app brings the C++ runtime in its own folder, where Windows
/// looks first, and is never given a library from any folder but that one and
/// Windows' own.
///
/// Windows does not come with this runtime. Without it ZOOD did not start, and
/// since Windows then looks in the folder a program is started from, a file of
/// that name beside a double-clicked PDF was run in its place, before the
/// first line of ours (row L172, `scripts/ci/alone-check.ps1`). An older
/// runtime on the PC is no good either: ONNX Runtime needs one at least as new
/// as the compiler it was built with.
///
/// The files are Microsoft's, from the redistributable folder of the compiler
/// that builds the app (THIRD-PARTY-NOTICES.md). They go to
/// `resources/windows/runtime` (git-ignored), which tauri.windows.conf.json
/// puts beside the program. A build that cannot find them stops here: left
/// out quietly, the fault would be back and no build machine would show it.
fn bring_the_cpp_runtime() {
    println!("cargo:rerun-if-env-changed=VCToolsRedistDir");
    let target = |name: &str| std::env::var(format!("CARGO_CFG_TARGET_{name}")).unwrap_or_default();
    if target("OS") != "windows" || target("ENV") != "msvc" {
        return;
    }
    // LOAD_LIBRARY_SEARCH_APPLICATION_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32, for
    // everything the program asks for as it starts.
    println!("cargo:rustc-link-arg-bins=/DEPENDENTLOADFLAG:0xA00");
    let arch = match target("ARCH").as_str() {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        other => panic!("no C++ runtime is known for {other}"),
    };
    let from = cpp_runtime_folder(arch).unwrap_or_else(|| {
        panic!("Microsoft's C++ runtime was not found beside the compiler: install \"C++ redistributable\" with the Visual Studio build tools")
    });
    let to = std::path::Path::new("resources/windows/runtime");
    std::fs::create_dir_all(to).expect("the folder for the C++ runtime");
    for name in CPP_RUNTIME {
        let file = from.join(name);
        // Written only when it changed: the bundler and cargo look at its time.
        let bytes =
            std::fs::read(&file).unwrap_or_else(|error| panic!("{}: {error}", file.display()));
        let kept = to.join(name);
        if std::fs::read(&kept).ok().as_deref() != Some(&bytes) {
            std::fs::write(&kept, bytes)
                .unwrap_or_else(|error| panic!("{}: {error}", kept.display()));
        }
        println!("cargo:rerun-if-changed={}", kept.display());
    }
}

/// `…\VC\Redist\MSVC\<newest>\<arch>\Microsoft.VC14x.CRT`, beside the
/// compiler cargo itself uses.
fn cpp_runtime_folder(arch: &str) -> Option<std::path::PathBuf> {
    let whole =
        |folder: &std::path::PathBuf| CPP_RUNTIME.iter().all(|name| folder.join(name).is_file());
    let in_version = |version: std::path::PathBuf| {
        std::fs::read_dir(version.join(arch))
            .ok()?
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| path.extension().is_some_and(|end| end == "CRT"))
            .find(whole)
    };
    if let Some(named) = std::env::var_os("VCToolsRedistDir") {
        if let Some(found) = in_version(named.into()) {
            return Some(found);
        }
    }
    let compiler = find_msvc_tools::find(&std::env::var("TARGET").ok()?, "cl.exe")?;
    let compiler = std::path::PathBuf::from(compiler.get_program());
    let vc = compiler
        .ancestors()
        .find(|folder| folder.join("Redist/MSVC").is_dir())?;
    let number = |path: &std::path::PathBuf| -> Option<Vec<u32>> {
        path.file_name()?
            .to_str()?
            .split('.')
            .map(|part| part.parse().ok())
            .collect()
    };
    let mut versions: Vec<_> = std::fs::read_dir(vc.join("Redist/MSVC"))
        .ok()?
        .flatten()
        .filter_map(|entry| Some((number(&entry.path())?, entry.path())))
        .collect();
    versions.sort();
    versions
        .into_iter()
        .rev()
        .find_map(|(_, path)| in_version(path))
}

/// llama.cpp's Metal code asks the system which macOS it is on
/// (`@available`), which compiles to a call into clang's own runtime
/// (`___isPlatformVersionAtLeast` in libclang_rt.osx.a). rustc links without
/// the C compiler's default libraries, so that runtime has to be named, or
/// the release link fails with the symbol undefined. The compiler says where
/// its runtime is.
fn link_clang_runtime() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return;
    }
    let clang = std::env::var("CC").unwrap_or_else(|_| "clang".into());
    let Ok(out) = std::process::Command::new(clang)
        .arg("--print-runtime-dir")
        .output()
    else {
        return;
    };
    let dir = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if !dir.is_empty()
        && std::path::Path::new(&dir)
            .join("libclang_rt.osx.a")
            .exists()
    {
        println!("cargo:rustc-link-search=native={dir}");
        println!("cargo:rustc-link-lib=static=clang_rt.osx");
    }
}
