mod chat;
mod config;
mod openai;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Load a `.env` if one exists (searched upward from the cwd, so the repo
    // root's `.env` is found in dev). Feeds `{env:VAR}` substitutions in
    // ai-playground.json, and the env-fallback provider when no config file exists.
    let _ = dotenvy::dotenv();

    tauri::Builder::default()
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
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
