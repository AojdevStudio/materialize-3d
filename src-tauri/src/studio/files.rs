//! The files in a project folder: the list, the `m3dfile://` protocol the
//! preview panel loads them through, the hand-offs to the operating system,
//! and the pop out window.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::UNIX_EPOCH;

use serde::Serialize;
use tauri::http::{header, Response, StatusCode};

use super::folder::{inside, Refused};
use super::print_info::{self, PrintInfo};
use super::window::{DEV_ORIGIN, FILE_SCHEME, POP_OUT_KEYS, POP_OUT_PREFIX};
use super::{project_dir, projects_root, META_DIR};

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct ProjectFile {
    /// Path inside the project, `/`-separated.
    rel: String,
    size: u64,
    modified_ms: u64,
    /// What a 3MF says about its print. Other files have none.
    #[serde(skip_serializing_if = "Option::is_none")]
    print: Option<PrintInfo>,
}

/// Folders a person never wants to see in the file list, beside every name that starts with a dot.
const SKIPPED: [&str; 3] = ["__pycache__", "node_modules", "venv"];

fn skipped(name: &str) -> bool {
    name.starts_with('.') || SKIPPED.contains(&name)
}

/// When a file last changed, in milliseconds since 1970: a file's version in the list and to a pop out.
fn modified_ms(meta: &std::fs::Metadata) -> std::io::Result<u64> {
    Ok(meta.modified()?.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64))
}

fn walk(root: &Path, dir: &Path, out: &mut Vec<ProjectFile>) -> std::io::Result<()> {
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name();
        if skipped(&name.to_string_lossy()) {
            continue;
        }
        let kind = entry.file_type()?;
        let path = entry.path();
        if kind.is_dir() {
            walk(root, &path, out)?;
        } else if kind.is_file() {
            let meta = entry.metadata()?;
            let modified_ms = modified_ms(&meta)?;
            let rel = path.strip_prefix(root).expect("walked under root").components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/");
            let print = rel.to_ascii_lowercase().ends_with(".3mf").then(|| print_info::read(&path));
            out.push(ProjectFile { rel, size: meta.len(), modified_ms, print });
        }
    }
    Ok(())
}

fn list(dir: &Path) -> Result<Vec<ProjectFile>, String> {
    let mut out = Vec::new();
    // A folder the person moved or deleted holds nothing, as the sidecar's `folderSummary` counts it. One that is there
    // and cannot be read, or whose presence cannot be checked, still fails below.
    if matches!(dir.try_exists(), Ok(false)) {
        return Ok(out);
    }
    walk(dir, dir, &mut out).map_err(|e| format!("listing {}: {e}", dir.display()))?;
    out.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms));
    Ok(out)
}

/// Every file in the project, newest first.
#[tauri::command]
pub fn studio_files(project: String) -> Result<Vec<ProjectFile>, String> {
    list(&project_dir(&project)?)
}

/// A file in a project, where it really is. The app's own records stay hidden, by name and where a link leads.
fn resolve(project: &str, rel: &str) -> Result<PathBuf, String> {
    let dir = project_dir(project)?;
    if Path::new(rel).starts_with(META_DIR) {
        return Err(format!("bad file path {rel:?}"));
    }
    let full = match inside(&dir, rel) {
        Ok(full) => full,
        Err(Refused::NotAName) => return Err(format!("bad file path {rel:?}")),
        Err(Refused::LeadsOutside) => return Err(format!("{rel} is outside the project")),
        Err(Refused::Unreadable(e)) => return Err(format!("{rel}: {e}")),
    };
    // The records check needs the project's real place. Both checks below use this one value, so a project folder that
    // is a link and moves after `inside` cannot pass one check against the old place and the other against the new.
    let root = dir.canonicalize().map_err(|e| format!("{}: {e}", dir.display()))?;
    if !full.starts_with(&root) || full.starts_with(root.join(META_DIR)) {
        return Err(format!("{rel} is outside the project"));
    }
    Ok(full)
}

/// A file inside one saved version (`<project>/.m3d/versions/v<N>/files/<rel>`), strictly isolated from the rest of `.m3d`.
fn resolve_version(project: &str, version: u32, rel: &str) -> Result<PathBuf, String> {
    if version == 0 {
        return Err("bad version".to_owned());
    }
    if Path::new(rel).components().any(|part| skipped(&part.as_os_str().to_string_lossy())) {
        return Err(format!("bad file path {rel:?}"));
    }
    let dir = project_dir(project)?;
    let root = match inside(&dir, format!("{META_DIR}/versions/v{version}/files")) {
        Ok(root) => root,
        Err(Refused::NotAName) => return Err("bad version".to_owned()),
        Err(Refused::LeadsOutside) => return Err(format!("{rel} is outside the project")),
        Err(Refused::Unreadable(e)) => return Err(format!("version {version}: {e}")),
    };
    let full = match inside(&root, rel) {
        Ok(full) => full,
        Err(Refused::NotAName) => return Err(format!("bad file path {rel:?}")),
        Err(Refused::LeadsOutside) => return Err(format!("{rel} is outside the project")),
        Err(Refused::Unreadable(e)) => return Err(format!("{rel}: {e}")),
    };
    if !full.is_file() {
        return Err(format!("{rel} is not a file"));
    }
    Ok(full)
}

fn saved_version(uri: &tauri::http::Uri) -> Option<Result<u32, String>> {
    let query = uri.query()?;
    for pair in query.split('&') {
        let Some((key, value)) = pair.split_once('=') else { continue };
        if key != "saved" {
            continue;
        }
        if value.is_empty() || value.starts_with('0') || !value.bytes().all(|b| b.is_ascii_digit()) {
            return Some(Err("bad version".to_owned()));
        }
        return Some(value.parse::<u32>().map_err(|_| "bad version".to_owned()));
    }
    None
}

fn spawn_detached(program: &str, args: &[&std::ffi::OsStr]) -> Result<(), String> {
    std::process::Command::new(program).args(args).spawn().map(drop).map_err(|e| format!("{program}: {e}"))
}

/// Shows the file in Finder (or the Linux file manager, at its folder).
#[tauri::command]
pub fn studio_reveal(project: String, rel: String) -> Result<(), String> {
    let path = resolve(&project, &rel)?;
    if cfg!(target_os = "macos") {
        spawn_detached("open", &["-R".as_ref(), path.as_os_str()])
    } else {
        spawn_detached("xdg-open", &[path.parent().expect("file has a folder").as_os_str()])
    }
}

/// Where projects live, for Settings to show and reveal.
#[tauri::command]
pub fn studio_projects_folder() -> Result<String, String> {
    made(projects_root()?)
}

/// Makes the projects folder when it is missing, since Reveal needs a folder that exists and the first project may not
/// be made yet.
fn made(root: PathBuf) -> Result<String, String> {
    std::fs::create_dir_all(&root).map_err(|e| format!("making {}: {e}", root.display()))?;
    Ok(root.to_string_lossy().into_owned())
}

/// Opens the Files and Folders pane of macOS Privacy settings, where the person lets the app read Documents.
#[tauri::command]
pub fn studio_open_files_privacy() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("/usr/bin/open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders")
            .status()
            .map_err(|e| format!("opening Privacy settings: {e}"))
            .and_then(|status| if status.success() { Ok(()) } else { Err(format!("opening Privacy settings ended with {status}")) })
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("Privacy settings for folders are a macOS setting.".to_owned())
    }
}

/// Opens a 3MF (or STL) in Bambu Studio.
#[tauri::command]
pub fn studio_open_in_bambu(project: String, rel: String) -> Result<(), String> {
    let path = resolve(&project, &rel)?;
    if cfg!(target_os = "macos") {
        let status = std::process::Command::new("open")
            .args(["-a".as_ref(), "BambuStudio".as_ref(), path.as_os_str()])
            .status()
            .map_err(|e| format!("open: {e}"))?;
        if !status.success() {
            return Err("Bambu Studio is not installed in Applications".to_owned());
        }
        Ok(())
    } else {
        spawn_detached("xdg-open", &[path.as_os_str()])
    }
}

/// Opens a project file in a window of its own. The window loads the app's page, which shows the file from the
/// `m3dfile://` protocol as the panel does, so its relative files still load. `version` is the file's time as the main
/// window listed it. The page asks `studio_file_version` and reloads the file when it changes. The window keeps the
/// main window's guard, so a page in it cannot go to the internet either.
#[tauri::command]
pub async fn studio_pop_out(app: tauri::AppHandle, project: String, rel: String, version: u64) -> Result<(), String> {
    let path = resolve(&project, &rel)?;
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let label = format!("{POP_OUT_PREFIX}{}", NEXT.fetch_add(1, Ordering::Relaxed));
    let query = |value: &str| percent_encoding::utf8_percent_encode(value, percent_encoding::NON_ALPHANUMERIC).to_string();
    let [project_key, rel_key, version_key] = POP_OUT_KEYS;
    let page = format!("index.html?{project_key}={}&{rel_key}={}&{version_key}={version}", query(&project), query(&rel));
    let title = path.file_name().map_or_else(|| rel.clone(), |name| name.to_string_lossy().into_owned());
    tauri::WebviewWindowBuilder::new(&app, label, tauri::WebviewUrl::App(page.into()))
        .title(title)
        .inner_size(1200.0, 820.0)
        .on_navigation(super::may_navigate)
        .build()
        .map(drop)
        .map_err(|e| format!("opening a window for {rel}: {e}"))
}

/// One project file's version, so a pop out can follow its file without listing the project. A file that is gone is an
/// error, which the pop out shows until the file comes back.
#[tauri::command]
pub async fn studio_file_version(project: String, rel: String) -> Result<u64, String> {
    let path = resolve(&project, &rel)?;
    std::fs::metadata(&path).and_then(|meta| modified_ms(&meta)).map_err(|e| format!("{rel}: {e}"))
}

fn content_type(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).as_deref() {
        Some("html" | "htm") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "text/javascript",
        Some("css") => "text/css",
        Some("json") => "application/json",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        Some("glb") => "model/gltf-binary",
        Some("gltf") => "model/gltf+json",
        Some("txt" | "md" | "py" | "scad") => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

/// The app's own pages: the bundled UI and the dev server. Only these may read across projects.
const APP_ORIGINS: &[&str] = &["tauri://localhost", DEV_ORIGIN];

/// What a preview page may load: its own project, inline code, and data it makes. No network.
const PREVIEW_CSP: &str = "default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:; form-action 'none'; base-uri 'self'";

/// The project and the path inside it. Each project is its own host,
/// `m3dfile://<project>/<path>`, so each is its own origin and a preview page
/// reads only its own project's files. There is no shared host, so a page
/// cannot move to one and read another project. The app ships for macOS.
/// Windows has no custom hosts, so it gets no previews.
fn request_parts(uri: &tauri::http::Uri) -> Option<(String, String)> {
    let project = uri.host().filter(|host| host.starts_with(|c: char| c.is_ascii_digit()))?.to_owned();
    let rel = uri.path().trim_start_matches('/').split('/').map(|part| percent_encoding::percent_decode_str(part).decode_utf8_lossy().into_owned()).collect::<Vec<_>>().join("/");
    Some((project, rel))
}

/// Serves project files. The preview frame loads pages from here so their
/// relative links work, and the 3D viewer fetches models. Only the app's own
/// window may read across projects.
fn serve(request: &tauri::http::Request<Vec<u8>>) -> Response<Vec<u8>> {
    let allow = request.headers().get(header::ORIGIN).and_then(|v| v.to_str().ok()).filter(|o| APP_ORIGINS.contains(o)).map(str::to_owned);
    let respond = |status: StatusCode, kind: &str, body: Vec<u8>| {
        let mut response = Response::builder()
            .status(status)
            .header(header::CONTENT_TYPE, kind)
            .header(header::CACHE_CONTROL, "no-store")
            // A preview page loads only its own project's files, so nothing it reads leaves the Mac.
            .header(header::CONTENT_SECURITY_POLICY, PREVIEW_CSP);
        if let Some(origin) = &allow {
            response = response.header(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin.as_str());
        }
        response.body(body).expect("valid response")
    };
    let Some((project, rel)) = request_parts(request.uri()) else {
        return respond(StatusCode::NOT_FOUND, "text/plain", b"no project".to_vec());
    };
    let found = match saved_version(request.uri()) {
        Some(Ok(version)) => resolve_version(&project, version, &rel),
        Some(Err(err)) => Err(err),
        None => resolve(&project, &rel),
    }
    .and_then(|path| std::fs::read(&path).map(|bytes| (path, bytes)).map_err(|e| e.to_string()));
    match found {
        Ok((path, bytes)) => respond(StatusCode::OK, content_type(&path), bytes),
        Err(e) => respond(StatusCode::NOT_FOUND, "text/plain", e.into_bytes()),
    }
}

pub fn register_protocol<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder.register_asynchronous_uri_scheme_protocol(FILE_SCHEME, |_ctx, request, responder| {
        std::thread::spawn(move || responder.respond(serve(&request)));
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_file_list_skips_the_names_the_sidecar_skips() {
        let contract = crate::sidecar::tests::contract();
        assert_eq!(SKIPPED, contract.skipped.names.as_slice());
        assert_eq!(META_DIR, contract.meta_dir);
        let samples = &contract.skipped.samples;
        assert!(samples.skipped.iter().all(|name| skipped(name)), "{:?}", samples.skipped);
        assert!(!samples.listed.iter().any(|name| skipped(name)), "{:?}", samples.listed);
    }

    #[test]
    fn settings_gets_a_projects_folder_that_exists_before_the_first_project() {
        let home = tempfile::tempdir().expect("tempdir");
        let root = home.path().join("Materialize 3D");
        assert_eq!(made(root.clone()).expect("made"), root.to_string_lossy());
        assert!(root.is_dir());
    }

    #[test]
    fn each_project_is_its_own_host_and_there_is_no_shared_one() {
        let parts = |uri: &str| request_parts(&uri.parse().expect("uri"));
        assert_eq!(parts("m3dfile://2026-11-06-clip/print/a%20b.3mf"), Some(("2026-11-06-clip".to_owned(), "print/a b.3mf".to_owned())));
        assert_eq!(parts("m3dfile://m3dfile.localhost/2026-11-06-clip/guide.html"), None);
        assert_eq!(parts("m3dfile://localhost/2026-11-06-clip/guide.html"), None);
    }

    /// Writes an empty file in `dir`, last changed `seconds` after 1970.
    fn put(dir: &Path, rel: &str, seconds: u64) {
        let path = dir.join(rel);
        std::fs::create_dir_all(path.parent().expect("a folder")).expect("mkdir");
        let file = std::fs::File::create(&path).expect("create");
        file.set_modified(UNIX_EPOCH + std::time::Duration::from_secs(seconds)).expect("mtime");
    }

    #[test]
    fn the_list_is_newest_first_and_skips_hidden_and_tool_folders_and_links() {
        let dir = tempfile::tempdir().expect("tempdir");
        put(dir.path(), "refs/photo.png", 1_000);
        put(dir.path(), "notes.txt", 2_000);
        put(dir.path(), "parts/arm.stl", 3_000);
        put(dir.path(), "print/arm.3mf", 4_000);
        for skipped in [".m3d/chat.json", ".hidden", "__pycache__/a.pyc", "node_modules/b.js", "venv/bin/python", "parts/.cache/c.stl"] {
            put(dir.path(), skipped, 9_000);
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(dir.path().join("notes.txt"), dir.path().join("linked.txt")).expect("link");

        let files = list(dir.path()).expect("list");
        let shown: Vec<_> = files.iter().map(|f| (f.rel.as_str(), f.modified_ms)).collect();
        assert_eq!(shown, [("print/arm.3mf", 4_000_000), ("parts/arm.stl", 3_000_000), ("notes.txt", 2_000_000), ("refs/photo.png", 1_000_000)]);
        assert_eq!(files[0].print, Some(PrintInfo::default()), "a 3MF that is not a zip holds nothing to show");
        assert!(files[1..].iter().all(|f| f.print.is_none()));
        assert_eq!(serde_json::to_value(&files[2]).expect("json"), serde_json::json!({ "rel": "notes.txt", "size": 0, "modifiedMs": 2_000_000 }));

    }

    /// The start screen reads each recent project's folder, and shows any error from that read.
    #[test]
    fn a_folder_that_was_moved_or_deleted_lists_as_empty_and_is_not_made_again() {
        let dir = tempfile::tempdir().expect("tempdir");
        let gone = dir.path().join("gone");
        assert_eq!(list(&gone).expect("no error").len(), 0);
        assert!(!gone.exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_that_is_there_and_cannot_be_read_is_an_error() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().expect("tempdir");
        let locked = dir.path().join("locked");
        std::fs::create_dir(&locked).expect("mkdir");
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).expect("chmod");
        let listed = list(&locked);
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o700)).expect("chmod back");
        let error = listed.expect_err("a locked folder");
        assert!(error.starts_with(&format!("listing {}: ", locked.display())), "{error}");
    }

    /// A project id no machine has, so each path stops at the check under test or at the missing folder.
    const NOT_MADE: &str = "2026-11-17-u1-not-made";

    #[test]
    fn a_file_path_must_name_a_plain_path_inside_the_project_and_not_its_records() {
        for rel in ["..", "../other/guide.html", "print/../guide.html", "/etc/passwd", "./guide.html", ".m3d", ".m3d/chat.json", ""] {
            assert_eq!(resolve(NOT_MADE, rel), Err(format!("bad file path {rel:?}")));
        }
        assert_eq!(resolve("../etc", "guide.html"), Err(r#"bad project id "../etc""#.to_owned()));
        // These pass the check by name and fail only because the project folder is missing.
        for rel in ["guide.html", "print/./guide.html", ".m3dx/guide.html"] {
            let missing = resolve(NOT_MADE, rel).expect_err("no project folder");
            assert!(missing.starts_with(&format!("{rel}: ")), "{rel:?}: {missing}");
        }
    }

    fn served(uri: &str, origin: Option<&str>) -> Response<Vec<u8>> {
        let mut request = tauri::http::Request::builder().uri(uri);
        if let Some(origin) = origin {
            request = request.header(header::ORIGIN, origin);
        }
        serve(&request.body(Vec::new()).expect("request"))
    }

    /// The preview policy as the app sends it today, written out so a change to it fails here.
    const CSP: &str = "default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:; form-action 'none'; base-uri 'self'";

    #[test]
    fn every_served_answer_carries_the_preview_policy_and_only_app_pages_may_read_across_projects() {
        let no_project = served("m3dfile://localhost/guide.html", Some("tauri://localhost"));
        assert_eq!(no_project.status(), StatusCode::NOT_FOUND);
        assert_eq!(no_project.body(), b"no project");
        let headers = no_project.headers();
        assert_eq!(headers[header::CONTENT_TYPE], "text/plain");
        assert_eq!(headers[header::CACHE_CONTROL], "no-store");
        assert_eq!(headers[header::CONTENT_SECURITY_POLICY], CSP);
        assert_eq!(headers[header::ACCESS_CONTROL_ALLOW_ORIGIN], "tauri://localhost");

        let record = format!("m3dfile://{NOT_MADE}/.m3d/chat.json");
        let allowed = |origin: Option<&str>| {
            served(&record, origin).headers().get(header::ACCESS_CONTROL_ALLOW_ORIGIN).map(|v| v.to_str().expect("ascii").to_owned())
        };
        assert_eq!(allowed(Some("http://localhost:1420")).as_deref(), Some("http://localhost:1420"));
        assert_eq!(allowed(Some("m3dfile://2026-11-17-other")), None);
        assert_eq!(allowed(Some("https://example.com")), None);
        assert_eq!(allowed(None), None);

        for (uri, body) in [
            (record.clone(), r#"bad file path ".m3d/chat.json""#),
            (format!("m3dfile://{NOT_MADE}/../2026-11-17-other/guide.html"), r#"bad file path "../2026-11-17-other/guide.html""#),
            (format!("m3dfile://{NOT_MADE}/%2e%2e/guide.html"), r#"bad file path "../guide.html""#),
        ] {
            let refused = served(&uri, None);
            assert_eq!(refused.status(), StatusCode::NOT_FOUND, "{uri}");
            assert_eq!(String::from_utf8_lossy(refused.body()), body, "{uri}");
            assert_eq!(refused.headers()[header::CONTENT_SECURITY_POLICY], CSP);
        }

        let missing = served(&format!("m3dfile://{NOT_MADE}/guide.html"), None);
        assert_eq!(missing.status(), StatusCode::NOT_FOUND);
        assert!(String::from_utf8_lossy(missing.body()).starts_with("guide.html: "));

        let bad_ver = served(&format!("m3dfile://{NOT_MADE}/hook.stl?saved=0"), None);
        assert_eq!(bad_ver.status(), StatusCode::NOT_FOUND);
        assert_eq!(String::from_utf8_lossy(bad_ver.body()), "bad version");

        let dot_in_ver = served(&format!("m3dfile://{NOT_MADE}/.m3d/chat.json?saved=1"), None);
        assert_eq!(dot_in_ver.status(), StatusCode::NOT_FOUND);
        assert_eq!(String::from_utf8_lossy(dot_in_ver.body()), r#"bad file path ".m3d/chat.json""#);

        let traversal_in_ver = served(&format!("m3dfile://{NOT_MADE}/../other/hook.stl?saved=1"), None);
        assert_eq!(traversal_in_ver.status(), StatusCode::NOT_FOUND);
        assert_eq!(String::from_utf8_lossy(traversal_in_ver.body()), r#"bad file path "../other/hook.stl""#);
    }

    #[test]
    fn saved_version_files_resolve_only_inside_their_version_files_folder() {
        let dir = tempfile::tempdir().expect("tempdir");
        put(dir.path(), ".m3d/versions/v2/files/hook.stl", 1_000);
        put(dir.path(), ".m3d/versions/v2/manifest.json", 1_000);
        put(dir.path(), ".m3d/chat.json", 1_000);
        let root = inside(dir.path(), format!("{META_DIR}/versions/v2/files")).expect("version files root");
        assert!(inside(&root, "hook.stl").expect("saved model").is_file());
        assert!(inside(&root, "../manifest.json").is_err());
        assert!(inside(&root, "../../../chat.json").is_err());
        assert_eq!(saved_version(&"m3dfile://2026-12-30-hook/hook.stl?saved=2".parse().unwrap()), Some(Ok(2)));
        assert_eq!(saved_version(&"m3dfile://2026-12-30-hook/hook.stl?v=100".parse().unwrap()), None);
        assert!(matches!(saved_version(&"m3dfile://2026-12-30-hook/hook.stl?saved=0".parse().unwrap()), Some(Err(_))));
        assert!(matches!(saved_version(&"m3dfile://2026-12-30-hook/hook.stl?saved=02".parse().unwrap()), Some(Err(_))));
    }

    /// The navigation guard and the file server answer different questions. The guard keeps the window off the
    /// internet, so a preview frame may still go to any server on this computer. The file server lets only the app's own
    /// pages read across projects, so a page on another local port reads nothing it could not read from the disk.
    #[test]
    fn a_preview_may_go_to_any_local_port_but_only_the_app_reads_across_projects() {
        let guide = format!("m3dfile://{NOT_MADE}/guide.html");
        let reads = |origin: &str| served(&guide, Some(origin)).headers().contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN);
        assert!(reads(DEV_ORIGIN) && reads("tauri://localhost"));
        for local in ["http://localhost:5173", "https://127.0.0.1:8443", "http://tauri.localhost"] {
            assert!(super::super::may_navigate(&local.parse().expect("url")), "{local}");
            assert!(!reads(local), "{local}");
        }
    }

    /// The window shows a page in a frame and a picture in an image, so each needs the content type that makes the
    /// webview show it. Text and models the window fetches and reads itself, whatever their type.
    #[test]
    fn every_page_and_picture_the_window_shows_is_served_as_one() {
        let kinds: std::collections::HashMap<String, Vec<String>> =
            serde_json::from_str(include_str!("../../../src/studio/extensions.json")).expect("the window's extensions");
        for (kind, served_as) in [("html", "text/html"), ("image", "image/")] {
            for ext in &kinds[kind] {
                let served = content_type(Path::new(&format!("file.{ext}")));
                assert!(served.starts_with(served_as), "{ext} is served as {served}");
            }
        }
    }
}
