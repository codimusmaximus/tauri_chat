mod chat;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(chat::CancelMap::default())
        .invoke_handler(tauri::generate_handler![
            chat::chat_stream,
            chat::chat_cancel,
            chat::list_models
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
