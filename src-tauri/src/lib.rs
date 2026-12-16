mod commands;
mod export;
mod media;
mod models;
mod paths;
mod preview;
mod project;
mod settings;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(export::ExportRegistry::default())
        .invoke_handler(tauri::generate_handler![
            commands::probe_media,
            commands::make_thumb,
            commands::reveal_in_explorer,
            commands::prepare_preview,
            commands::make_proxy,
            commands::export_project,
            commands::cancel_job,
            commands::save_project,
            commands::load_project,
            commands::autosave_project,
            commands::load_autosave,
            commands::clear_autosave,
            commands::get_settings,
            commands::save_settings,
            commands::clear_proxy_cache,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
