fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/macos_speech_mp3.h");
        println!("cargo:rerun-if-changed=src/macos_speech_mp3.m");
        println!("cargo:rerun-if-changed=src/macos_speech.m");
        println!("cargo:rerun-if-changed=src/macos_speech_palette.h");
        println!("cargo:rerun-if-changed=src/macos_speech_palette.m");
        println!("cargo:rustc-link-lib=framework=AppKit");
        println!("cargo:rustc-link-lib=framework=Speech");
        println!("cargo:rustc-link-lib=framework=UniformTypeIdentifiers");
        println!("cargo:rustc-link-lib=framework=AVFoundation");
        cc::Build::new().flag("-fobjc-arc").flag("-fblocks").files(["src/macos_speech_mp3.m", "src/macos_speech.m", "src/macos_speech_palette.m"]).compile("blok_macos_speech");
        println!("cargo:rerun-if-changed=src/macos_quit.m");
        println!("cargo:rerun-if-changed=src/macos_notifications.m");
        println!("cargo:rustc-link-lib=framework=UserNotifications");
        cc::Build::new().flag("-fobjc-arc").flag("-fblocks").file("src/macos_notifications.m").compile("blok_macos_notifications");
        cc::Build::new().file("src/macos_quit.m").compile("blok_macos_quit");
        println!("cargo:rerun-if-changed=src/macos_biometry.m");
        println!("cargo:rustc-link-lib=framework=LocalAuthentication");
        cc::Build::new().flag("-fobjc-arc").flag("-fblocks").file("src/macos_biometry.m").compile("blok_macos_biometry");
    }
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(&[
                "speech_session", "notification_permission", "post_system_notification", "open_notification_settings", "take_page_link", "open_calendar_authorization", "open_external", "embedded_server_available", "ensure_embedded_server", "embedded_agent_origin", "embedded_device_session", "connect_local_codex", "embedded_workspace_backup", "close_editor_window", "arm_editor_close", "finish_editor_close", "load_cloud_session", "save_cloud_session", "load_workspace_file", "save_workspace_file", "workspace_data_directory", "save_workspace_asset", "workspace_asset_path", "delete_workspace_file", "vault_init", "vault_commit", "vault_log", "vault_restore", "vault_set_remote", "vault_remote", "vault_sync", "backup_set_token", "backup_has_token", "private_key_store", "private_key_unlock", "private_key_forget", "save_workspace_export",
                "agent_provider_status", "agent_ask", "agent_cancel",
                "project_inspect", "project_tree", "project_read", "project_diff", "project_log", "project_actions", "project_run", "project_cancel", "project_links_save", "project_links_load", "projects_discover",
                "secrets_list", "secrets_project", "secrets_set", "secrets_delete",
                "demandes_list", "demande_create", "demande_keep", "demande_cancel", "demande_diff",
                "terminal_open", "terminal_write", "terminal_resize", "terminal_close", "terminal_reset",
                "list_local_skill_files", "open_local_skill_file",
                "test_local_embeddings", "compare_embedding_profiles", "local_embedding_models", "ai_local_status", "ai_local_save", "ai_local_delete", "ai_local_models", "ai_local_respond", "ai_local_editor_respond", "ai_local_cancel",
            ])),
    )
    .expect("failed to run tauri build script");
}
