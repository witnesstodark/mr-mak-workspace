//! Windows notifications for a chat that needs the owner while Mr. Mak is in the
//! background. The toast uses the Chats window's AppUserModelID, which the Start
//! menu shortcut carries, so Windows shows it under Mr. Mak Chats.
use tauri::Manager;
use tauri_winrt_notification::Toast;

pub fn show(app: &tauri::AppHandle, chat: String, title: &str, body: &str) {
    // The owner is looking at Mr. Mak: the chat's own highlight is enough.
    let in_front = ["workspace", "chats"].iter().any(|label| app.get_webview_window(label)
        .is_some_and(|window| window.is_focused().unwrap_or(false) && !window.is_minimized().unwrap_or(false)));
    if in_front { return; }
    let handle = app.clone();
    let result = Toast::new(&crate::window_identity::app_id(app, "chats"))
        .title(title).text1(body)
        .on_activated(move |_| {
            let app = handle.clone();
            let chat = chat.clone();
            let _ = handle.run_on_main_thread(move || {
                crate::reveal(&app, "chats");
                if !chat.is_empty() { crate::send_service(&app, &serde_json::json!({ "type": "open-chat", "id": chat })); }
            });
            Ok(())
        })
        .show();
    // The service log is where the owner's diagnostics live.
    if let Err(error) = result { crate::send_service(app, &serde_json::json!({ "type": "notify-failed", "error": error.to_string() })); }
}
