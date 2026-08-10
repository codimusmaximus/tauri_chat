mod chat;
mod config;
mod openai;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Load a `.env` if one exists (searched upward from the cwd, so the repo
    // root's `.env` is found in dev). Feeds `{env:VAR}` substitutions in
    // ai-playground.json, and the env-fallback provider when no config file exists.
    let _ = dotenvy::dotenv();

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(chat::CancelMap::default())
        .invoke_handler(tauri::generate_handler![
            chat::chat_stream,
            chat::chat_cancel,
            chat::get_config,
            chat::list_provider_models
        ]);

    // Embedded WebDriver for e2e testing (@wdio/tauri-service). Debug builds
    // only — it serves an automation HTTP server so it must never ship in
    // release. It starts the server only when a port is configured
    // (TAURI_WEBDRIVER_PORT / embedded provider), so normal `tauri dev` runs
    // are unaffected.
    #[cfg(debug_assertions)]
    let builder = builder.plugin(tauri_plugin_wdio_webdriver::init());

    builder
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
