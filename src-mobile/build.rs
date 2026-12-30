fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&["paired_computer", "pairing_attempt", "pair", "cancel_pair", "forget", "stop_model_reads", "draft_load", "draft_save", "link_watch", "phone_requests"])))
        .expect("failed to run tauri-build");
}
