//! In-app updates from the latest published GitHub release (issue #72).
//!
//! The window checks at launch, on a timer, and on demand. A check returns
//! an offer only after the plugin verifies the archive and signed version.
//! Only an explicit click can install it. The build gate stays closed from
//! the final draft save through restart, and reopens on any failure.

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Listener, Runtime, State};
use tauri_plugin_updater::{Update, Updater, UpdaterExt};
use tokio::sync::{MappedMutexGuard, Mutex, MutexGuard};

use crate::build_gate::{BuildGate, Closed};
use crate::studio::quit::{QuitFlush, Updating};

/// The update the last check found, kept for `update_install`.
#[derive(Default)]
pub struct PendingUpdate {
    slot: Mutex<Option<Package>>,
    next_id: AtomicU32,
}

impl PendingUpdate {
    /// Keep the exact verified bytes locked until the install finishes, including the build wait.
    fn claim(&self, version: &str, package_id: u32) -> Result<MappedMutexGuard<'_, Package>, &'static str> {
        let slot = self.slot.try_lock().map_err(|_| "An update is already in progress.")?;
        MutexGuard::try_map(slot, |slot| {
            slot.as_mut().filter(|p| p.id == package_id && p.update.version == version)
        })
        .map_err(|_| "This update changed. Check for updates again.")
    }
}

struct Package {
    id: u32,
    update: Update,
    verified: Vec<u8>,
}

pub(crate) const SAVE_EVENT: &str = "update:save";

/// What a check found, as the UI reads it.
#[derive(Debug, PartialEq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum UpdateCheck {
    #[serde(rename_all = "camelCase")]
    UpToDate { current_version: String },
    #[serde(rename_all = "camelCase")]
    Available {
        current_version: String,
        package_id: u32,
        version: String,
        notes: Option<String>,
        date: Option<String>,
    },
}

/// Download progress, sent to the main webview while an update downloads.
pub const PROGRESS_EVENT: &str = "update:progress";

#[derive(Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(rename = "UpdateProgress"))]
#[serde(rename_all = "camelCase")]
pub(crate) struct Progress {
    downloaded: u64,
    total: Option<u64>,
}

/// How many passes a downloaded update is waiting for, sent at each check. 0 means it installs now.
pub const WAITING_EVENT: &str = "update:waiting";

/// Bytes between two progress events, so a large archive does not flood the UI.
const PROGRESS_STEP: u64 = 1 << 20;

/// Bound the feed check and each archive read. A large download can keep making progress.
const CHECK_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

fn updater<R: Runtime>(app: &AppHandle<R>) -> Result<Updater, String> {
    let builder = app
        .updater_builder()
        .timeout(CHECK_TIMEOUT)
        .configure_client(|client| client.connect_timeout(CHECK_TIMEOUT).read_timeout(CHECK_TIMEOUT));
    // The verification harness points debug builds at a local test feed. Release builds never compile this.
    #[cfg(debug_assertions)]
    let builder = match std::env::var("M3D_E2E_UPDATE_FEED") {
        Ok(feed) => builder
            .endpoints(vec![feed.parse().map_err(|e| format!("M3D_E2E_UPDATE_FEED: {e}"))?])
            .map_err(|e| format!("M3D_E2E_UPDATE_FEED: {e}"))?,
        Err(_) => builder,
    };
    builder.build().map_err(|e| format!("Could not set up the updater: {e}"))
}

fn describe(current_version: &str, found: Option<&Package>) -> UpdateCheck {
    match found {
        None => UpdateCheck::UpToDate {
            current_version: current_version.to_owned(),
        },
        Some(Package { id, update, .. }) => UpdateCheck::Available {
            package_id: *id,
            current_version: current_version.to_owned(),
            version: update.version.clone(),
            notes: update.body.clone().filter(|notes| !notes.trim().is_empty()),
            date: update.raw_json.get("pub_date").and_then(|date| date.as_str()).map(str::to_owned),
        },
    }
}

/// Asks the feed for a newer release. Only a version above the running one counts.
#[tauri::command]
pub async fn update_check<R: Runtime>(app: AppHandle<R>, pending: State<'_, PendingUpdate>) -> Result<UpdateCheck, String> {
    let current_version = app.package_info().version.to_string();
    let mut slot = pending.slot.lock().await;
    let Some(update) = updater(&app)?.check().await.map_err(|e| {
        log::warn!("updater: check failed: {e}");
        "Could not check for updates. Check your connection and try again."
    })?
    else {
        *slot = None;
        return Ok(describe(&current_version, None));
    };
    if let Some(p) = slot.as_mut() {
        if p.update.version == update.version && p.update.signature == update.signature && p.update.download_url == update.download_url {
            p.update = update;
            return Ok(describe(&current_version, Some(p)));
        }
    }
    let mut downloaded = 0u64;
    let mut reported = 0u64;
    let report = |downloaded, total| {
        if let Err(e) = app.emit(PROGRESS_EVENT, Progress { downloaded, total }) {
            log::warn!("updater: could not report download progress: {e}");
        }
    };
    report(0, None);
    let verified = update
        .download(
            |chunk, total| {
                downloaded += chunk as u64;
                if downloaded - reported >= PROGRESS_STEP || total == Some(downloaded) {
                    reported = downloaded;
                    report(downloaded, total);
                }
            },
            || {},
        )
        .await
        .map_err(|e| {
            log::warn!("updater: download or verification failed: {e}");
            "Materialize 3D could not download or verify the update. Try again."
        })?;
    log::info!("updater: verified {}", update.version);
    *slot = Some(Package {
        id: pending.next_id.fetch_add(1, Ordering::Relaxed),
        update,
        verified,
    });
    Ok(describe(&current_version, slot.as_ref()))
}

async fn save_window<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let reply = format!("update:saved:{}", NEXT.fetch_add(1, Ordering::Relaxed));
    let (tx, rx) = tokio::sync::oneshot::channel();
    let listener = app.once(reply.clone(), move |event| {
        let _ = tx.send(event.payload() == "true");
    });
    let saved = app.emit(SAVE_EVENT, reply).is_ok() && matches!(tokio::time::timeout(std::time::Duration::from_secs(60), rx).await, Ok(Ok(true)));
    app.unlisten(listener);
    if saved {
        Ok(())
    } else {
        Err("Your draft could not be saved. The app stayed open.".into())
    }
}

#[tauri::command]
pub async fn update_install(
    app: AppHandle,
    gate: State<'_, Arc<BuildGate>>,
    quit: State<'_, QuitFlush>,
    pending: State<'_, PendingUpdate>,
    version: String,
    package_id: u32,
) -> Result<(), String> {
    let package = pending.claim(&version, package_id)?;
    let waiting = |passes: usize| {
        if let Err(e) = app.emit(WAITING_EVENT, passes) {
            log::warn!("updater: could not report the passes it waits for: {e}");
        }
    };
    let _closed = install_when_idle(&gate, &quit, waiting, || async {
        save_window(&app).await?;
        package.update.install(&package.verified).map_err(|e| {
            log::warn!("updater: install failed: {e}");
            "The update could not be installed. Try again.".to_owned()
        })
    })
    .await?;
    log::info!("updater: installed {}; restarting", version);
    app.restart()
}

/// Waits until no work holds the gate, then runs `install`. `waiting` hears how
/// many passes are held at each check. Work is refused from the end of the wait
/// until `install` fails, or until the returned guard drops. The caller holds it
/// through the restart.
async fn install_when_idle<'a, F: std::future::Future<Output = Result<(), String>>>(
    gate: &'a BuildGate,
    quit: &'a QuitFlush,
    waiting: impl FnMut(usize),
    install: impl FnOnce() -> F,
) -> Result<(Closed<'a>, Updating<'a>), String> {
    let closed = gate.close_when_idle(waiting).await;
    let updating = quit.begin_update()?;
    install().await?;
    Ok((closed, updating))
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, Ordering};

    use tauri::test::{mock_builder, mock_context, noop_assets, MockRuntime};

    use super::*;

    /// Throwaway minisign keys made for these tests with `tauri signer generate`.
    /// The private halves were never kept.
    const KEY_A: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDRGNEY4QzMzNzkzNTk4NjgKUldSb21EVjVNNHhQVDg1SXZMOEJrbEd3dXY5a0xhVHJJRnhlbStjWEh3Q2NqSXBCVnVOWFZuRTAK";
    const KEY_B: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEQwRDIwMzk2MDQwRDAwMjAKUldRZ0FBMEVsZ1BTMExOMDUvNDd5NU4zMVFwcHZzbVlNTUQ3bXZIVlBKRHVadjVROHdxTVhiZzUK";
    /// `ARCHIVE` signed with key A by `tauri signer sign --app-version 9.9.9`.
    const ARCHIVE: &[u8] = b"materialize-3d updater test archive\n";
    const ARCHIVE_SIG: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVSb21EVjVNNHhQVHdsMDlKMzNrVkFJN1VNNU52cWRYbFhRbnFDdndxNUlUZXcxSFNzd0pucjVYeDBYRlpWSjFjNVZjQzk3eTQrK2d3aDBQZnNMbWF0cmljclRKSFFLQXdrPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzkzNDg4NTk5CWZpbGU6cGF5bG9hZC5iaW4JdmVyc2lvbjo5LjkuOQp6RVJEMk1RVWh4Y21kZDJ1RXNSczZuNktzeFh4bmJWZmxmQ3drOUYybzd6WTlQeTVrWjVnN0tVS0JmMW5OWmkzN1hyQ1AveUxGQjA5MVFqN2hLTVJBZz09Cg==";
    const SIGNED_VERSION: &str = "9.9.9";

    /// Serves `latest.json` announcing `version` for the `test` target, and the archive bytes.
    async fn feed(version: &str, archive: &'static [u8]) -> url::Url {
        serve_feed(version, axum::routing::get(move || async move { archive })).await
    }

    async fn serve_feed(version: &str, archive: axum::routing::MethodRouter) -> url::Url {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let base = format!("http://{}", listener.local_addr().expect("addr"));
        let latest = serde_json::json!({
            "version": version,
            "notes": "What changed",
            "pub_date": "2026-11-01T12:00:00Z",
            "platforms": { "test": { "signature": ARCHIVE_SIG, "url": format!("{base}/archive.tar.gz") } },
        });
        let router = axum::Router::new()
            .route("/latest.json", axum::routing::get(move || async move { axum::Json(latest) }))
            .route("/archive.tar.gz", archive);
        tokio::spawn(async move { axum::serve(listener, router).await.expect("serve") });
        format!("{base}/latest.json").parse().expect("url")
    }

    /// A mock app whose updater runs with the shipped `plugins.updater` config, except for the key.
    fn app(pubkey: &str) -> tauri::App<MockRuntime> {
        configured_app(pubkey, None)
    }

    fn configured_app(pubkey: &str, endpoint: Option<url::Url>) -> tauri::App<MockRuntime> {
        let shipped: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).expect("tauri.conf.json");
        let mut context = mock_context(noop_assets());
        context
            .config_mut()
            .plugins
            .0
            .insert("updater".into(), shipped["plugins"]["updater"].clone());
        if let Some(endpoint) = endpoint {
            context.config_mut().plugins.0.get_mut("updater").unwrap()["endpoints"] = serde_json::json!([endpoint]);
        }
        mock_builder()
            .manage(PendingUpdate::default())
            .plugin(tauri_plugin_updater::Builder::new().target("test").pubkey(pubkey).build())
            .build(context)
            .expect("mock app")
    }

    async fn check(app: &tauri::App<MockRuntime>, feed: url::Url) -> Option<Update> {
        let updater = app.updater_builder().endpoints(vec![feed]).expect("endpoint").build().expect("updater");
        updater.check().await.expect("check")
    }

    fn current(app: &tauri::App<MockRuntime>) -> String {
        app.package_info().version.to_string()
    }

    #[tokio::test]
    async fn a_stalled_archive_releases_the_slot_for_the_next_check() {
        use tauri::Manager;
        let first = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let archive = axum::routing::get(move || {
            let stall = first.swap(false, Ordering::Relaxed);
            async move {
                if stall {
                    std::future::pending::<()>().await;
                }
                ARCHIVE
            }
        });
        let app = configured_app(KEY_A, Some(serve_feed(SIGNED_VERSION, archive).await));
        let check = || update_check(app.handle().clone(), app.state());
        let result = tokio::time::timeout(CHECK_TIMEOUT + std::time::Duration::from_secs(5), check())
            .await
            .expect("the updater must stop waiting for the stalled archive");
        assert!(result.is_err());
        assert!(app.state::<PendingUpdate>().slot.try_lock().unwrap().is_none());
        assert!(matches!(check().await.unwrap(), UpdateCheck::Available { .. }));
    }

    #[tokio::test]
    async fn checks_offer_only_verified_downloads_and_reuse_them() {
        use tauri::Manager;
        let app = configured_app(KEY_A, Some(feed(SIGNED_VERSION, ARCHIVE).await));
        let offer = update_check(app.handle().clone(), app.state()).await.expect("check");
        assert!(matches!(offer, UpdateCheck::Available { .. }));
        assert_eq!(app.state::<PendingUpdate>().slot.lock().await.as_ref().unwrap().verified, ARCHIVE);
        assert_eq!(update_check(app.handle().clone(), app.state()).await.unwrap(), offer);
        let rejected = configured_app(KEY_B, Some(feed(SIGNED_VERSION, ARCHIVE).await));
        assert!(update_check(rejected.handle().clone(), rejected.state()).await.is_err());
        assert!(rejected.state::<PendingUpdate>().slot.lock().await.is_none());
    }

    #[tokio::test]
    async fn only_the_current_offer_can_claim_the_verified_bytes_once_at_a_time() {
        use tauri::Manager;
        let app = configured_app(KEY_A, Some(feed(SIGNED_VERSION, ARCHIVE).await));
        let pending = app.state::<PendingUpdate>();
        let offered = |check| match check {
            UpdateCheck::Available { package_id, .. } => package_id,
            _ => panic!("expected a verified offer"),
        };
        let first = offered(update_check(app.handle().clone(), pending.clone()).await.unwrap());
        assert!(pending.claim("0.0.1", first).is_err());
        let held = pending.claim(SIGNED_VERSION, first).unwrap();
        assert_eq!(held.verified, ARCHIVE);
        assert_eq!(pending.claim(SIGNED_VERSION, first).err(), Some("An update is already in progress."));
        drop(held);

        // A second feed serves the same signed release at a different URL.
        let moved = configured_app(KEY_A, Some(feed(SIGNED_VERSION, ARCHIVE).await));
        let second = offered(update_check(moved.handle().clone(), pending.clone()).await.unwrap());
        assert_ne!(first, second);
        assert!(pending.claim(SIGNED_VERSION, first).is_err());
        assert_eq!(pending.claim(SIGNED_VERSION, second).unwrap().verified, ARCHIVE);

        let withdrawn = configured_app(KEY_A, Some(feed(&current(&app), ARCHIVE).await));
        let check = update_check(withdrawn.handle().clone(), pending.clone()).await.unwrap();
        assert!(matches!(check, UpdateCheck::UpToDate { .. }));
        assert!(pending.claim(SIGNED_VERSION, second).is_err());
    }

    #[test]
    fn the_shipped_feed_is_the_latest_github_release_and_requires_signed_versions() {
        let shipped: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).expect("tauri.conf.json");
        let updater = &shipped["plugins"]["updater"];
        assert_eq!(
            updater["endpoints"],
            serde_json::json!(["https://github.com/AojdevStudio/materialize-3d/releases/latest/download/latest.json"])
        );
        assert_eq!(updater["requireSignedVersion"], true);
        assert!(updater.get("dangerousInsecureTransportProtocol").is_none());
    }

    #[tokio::test]
    async fn a_newer_version_is_offered_with_its_notes_and_date() {
        let app = app(KEY_A);
        let package = Package {
            id: 1,
            update: check(&app, feed(SIGNED_VERSION, ARCHIVE).await).await.unwrap(),
            verified: ARCHIVE.to_vec(),
        };
        assert_eq!(
            describe(&current(&app), Some(&package)),
            UpdateCheck::Available {
                package_id: package.id,
                current_version: current(&app),
                version: SIGNED_VERSION.into(),
                notes: Some("What changed".into()),
                date: Some("2026-11-01T12:00:00Z".into()),
            }
        );
    }

    #[tokio::test]
    async fn the_same_or_an_older_version_is_not_offered() {
        let app = app(KEY_A);
        for version in [current(&app), "0.0.1".to_owned()] {
            let found = check(&app, feed(&version, ARCHIVE).await).await;
            assert!(found.is_none(), "{version} must not be offered over {}", current(&app));
            assert_eq!(
                describe(&current(&app), None),
                UpdateCheck::UpToDate {
                    current_version: current(&app)
                }
            );
        }
    }

    #[tokio::test]
    async fn an_archive_with_a_good_signature_downloads() {
        let app = app(KEY_A);
        let update = check(&app, feed(SIGNED_VERSION, ARCHIVE).await).await.expect("offered");
        assert_eq!(update.download(|_, _| {}, || {}).await.expect("verified"), ARCHIVE);
    }

    #[tokio::test]
    async fn a_quit_already_saving_prevents_installation() {
        use tauri::Manager;
        let app = app(KEY_A);
        app.manage(QuitFlush::default());
        let gate = BuildGate::default();
        let quit = app.state::<QuitFlush>();
        assert!(QuitFlush::hold(app.handle(), |_| {}));
        let result = install_when_idle(&gate, &quit, |_| {}, || async {
            panic!("must not install over an ordinary quit")
        }).await;
        assert!(result.is_err());
        assert!(BuildGate::enter_owned(&gate).is_some());
    }

    #[tokio::test]
    async fn quit_cannot_interrupt_install_and_can_try_again_after_failure() {
        use tauri::Manager;
        let app = app(KEY_A);
        app.manage(QuitFlush::default());
        let gate = BuildGate::default();
        let quit = app.state::<QuitFlush>();
        let result = install_when_idle(&gate, &quit, |_| {}, || async {
            assert!(QuitFlush::hold(app.handle(), |_| panic!("quit interrupted installation")));
            Err("disk full".into())
        }).await;
        assert!(matches!(result, Err(e) if e == "disk full"));
        let (done, finished) = std::sync::mpsc::channel();
        assert!(QuitFlush::hold(app.handle(), move |_| done.send(()).unwrap()));
        crate::studio::quit::studio_flushed(app.state::<QuitFlush>());
        finished.recv_timeout(std::time::Duration::from_secs(1)).expect("ordinary quit works after failure");
    }

    #[tokio::test]
    async fn a_failed_save_stops_the_restart_and_reopens_the_gate() {
        let app = app(KEY_A);
        let handle = app.handle().clone();
        app.once(SAVE_EVENT, move |event| {
            let reply: String = serde_json::from_str(event.payload()).unwrap();
            handle.emit(&reply, false).unwrap();
        });
        let gate = BuildGate::default();
        let quit = QuitFlush::default();
        let result = install_when_idle(
            &gate,
            &quit,
            |_| {},
            || async {
                save_window(app.handle()).await?;
                panic!("an unsaved draft must prevent installation")
            },
        )
        .await;
        assert!(result.err().expect("save fails").contains("draft"));
        assert!(BuildGate::enter_owned(&gate).is_some());
    }

    #[tokio::test]
    async fn an_archive_signed_by_another_key_is_refused() {
        let app = app(KEY_B);
        let update = check(&app, feed(SIGNED_VERSION, ARCHIVE).await).await.expect("offered");
        assert!(update.download(|_, _| {}, || {}).await.is_err());
    }

    #[tokio::test]
    async fn an_archive_changed_after_signing_is_refused() {
        let app = app(KEY_A);
        let update = check(&app, feed(SIGNED_VERSION, b"materialize-3d updater test archive, changed\n").await)
            .await
            .expect("offered");
        assert!(update.download(|_, _| {}, || {}).await.is_err());
    }

    #[tokio::test]
    async fn a_signature_made_for_another_version_is_refused() {
        // A feed that pairs a higher version with an older release's archive and signature.
        let app = app(KEY_A);
        let update = check(&app, feed("10.0.0", ARCHIVE).await).await.expect("offered");
        assert!(update.download(|_, _| {}, || {}).await.is_err());
    }

    /// The feed answers with a server error. It keeps its port while the test runs, so no other test's server can
    /// answer in its place.
    #[tokio::test]
    async fn a_failed_check_is_an_error() {
        let app = app(KEY_A);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let failing = format!("http://{}/latest.json", listener.local_addr().expect("addr"));
        let asked = Arc::new(AtomicBool::new(false));
        let router = axum::Router::new().route(
            "/latest.json",
            axum::routing::get({
                let asked = asked.clone();
                move || async move {
                    asked.store(true, Ordering::SeqCst);
                    axum::http::StatusCode::INTERNAL_SERVER_ERROR
                }
            }),
        );
        tokio::spawn(async move { axum::serve(listener, router).await.expect("serve") });
        let updater = app.updater_builder().endpoints(vec![failing.parse().expect("url")]).expect("endpoint").build().expect("updater");
        assert!(updater.check().await.is_err());
        assert!(asked.load(Ordering::SeqCst), "the check never reached the feed");
    }

    #[tokio::test]
    async fn running_work_holds_the_install_and_restart_until_it_ends() {
        let gate = BuildGate::default();
        let quit = QuitFlush::default();
        let work = BuildGate::enter_owned(&gate).expect("work starts");
        let installed = AtomicBool::new(false);
        let mut update = std::pin::pin!(install_when_idle(&gate, &quit, |_| {}, || async {
            installed.store(true, Ordering::SeqCst);
            Ok(())
        }));
        let wait = std::time::Duration::from_millis(100);
        assert!(tokio::time::timeout(wait, &mut update).await.is_err(), "the update waits while the work runs");
        assert!(!installed.load(Ordering::SeqCst), "nothing installs while work runs");
        drop(work);
        let _installed =
            tokio::time::timeout(wait, &mut update).await.expect("the update goes ahead once the work ends").expect("installed");
        assert!(installed.load(Ordering::SeqCst));
    }

    #[tokio::test]
    async fn no_work_starts_from_the_install_until_the_restart() {
        let gate = BuildGate::default();
        let quit = QuitFlush::default();
        let _installed = install_when_idle(&gate, &quit, |_| {}, || async {
            assert!(BuildGate::enter_owned(&gate).is_none(), "no work starts between the idle check and the install");
            Ok(())
        })
        .await
        .expect("installed");
        assert!(BuildGate::enter_owned(&gate).is_none(), "the restart would cut off work that starts now");
    }

    #[tokio::test]
    async fn a_failed_install_lets_work_start_again() {
        let gate = BuildGate::default();
        let quit = QuitFlush::default();
        let error = install_when_idle(&gate, &quit, |_| {}, || async { Err("disk full".into()) }).await.err().expect("install fails");
        assert_eq!(error, "disk full");
        assert!(BuildGate::enter_owned(&gate).is_some(), "the app runs on and work starts again");
    }

    #[test]
    fn the_webview_cannot_call_the_updater_plugin_directly() {
        let mut context = crate::app_context();
        let authority = context.runtime_authority_mut();
        for command in ["check", "download", "install", "download_and_install"] {
            let command = format!("plugin:updater|{command}");
            assert!(
                authority.resolve_access(&command, "main", "main", &tauri::ipc::Origin::Local).is_none(),
                "the main webview must install only through update_install, not {command}"
            );
        }
    }
}
