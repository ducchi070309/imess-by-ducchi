use tauri::{
    image::Image,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};

const INJECT_JS: &str = include_str!("inject.js");
const INSTAGRAM_INBOX_URL: &str = "https://www.instagram.com/direct/inbox/";
const TRAY_ID: &str = "imess-tray";

/// Remove tracking query parameters and unwrap Instagram / Facebook link redirects.
fn clean_external_url(raw: &str) -> String {
    let Ok(mut parsed) = Url::parse(raw) else {
        return raw.to_string();
    };

    // Unwrap l.instagram.com/?u=... or l.facebook.com/?u=...
    if let Some(host) = parsed.host_str() {
        let h = host.to_ascii_lowercase();
        if h == "l.instagram.com" || h == "l.facebook.com" || h == "lm.facebook.com" {
            if let Some((_, target)) = parsed.query_pairs().find(|(k, _)| k == "u") {
                if let Ok(inner) = Url::parse(&target) {
                    parsed = inner;
                }
            }
        }
    }

    let tracking_keys = [
        "fbclid",
        "igsh",
        "igshid",
        "utm_source",
        "utm_medium",
        "utm_campaign",
        "utm_term",
        "utm_content",
        "utm_id",
        "gclid",
        "si",
        "mc_cid",
        "mc_eid",
    ];

    let kept: Vec<(String, String)> = parsed
        .query_pairs()
        .filter(|(k, _)| {
            let kl = k.to_ascii_lowercase();
            !tracking_keys.iter().any(|tk| *tk == kl)
        })
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();

    if kept.is_empty() {
        parsed.set_query(None);
    } else {
        parsed.query_pairs_mut().clear().extend_pairs(kept);
    }

    parsed.to_string()
}

fn is_internal_domain(host: &str) -> bool {
    let h = host.to_ascii_lowercase();
    if h == "l.instagram.com" || h == "l.facebook.com" || h == "lm.facebook.com" {
        return false;
    }
    let allowed = [
        "instagram.com",
        "facebook.com",
        "meta.com",
        "fbcdn.net",
        "cdninstagram.com",
        "fbsbx.com",
        "messenger.com",
        "threads.net",
        "threads.com",
        "accounts.google.com",
    ];
    allowed
        .iter()
        .any(|domain| h == *domain || h.ends_with(&format!(".{}", domain)))
}

fn handle_navigation(url: &Url) -> bool {
    match url.scheme() {
        "about" | "blob" | "data" | "javascript" => true,
        "http" | "https" => {
            if let Some(host) = url.host_str() {
                if is_internal_domain(host) {
                    return true;
                }
            }
            let cleaned = clean_external_url(url.as_str());
            let _ = open::that(&cleaned);
            false
        }
        _ => {
            let _ = open::that(url.as_str());
            false
        }
    }
}

/// Parse leading unread count from Instagram's document title, e.g. "(3) Instagram"
fn parse_unread_from_title(title: &str) -> u32 {
    let trimmed = title.trim();
    if let Some(rest) = trimmed.strip_prefix('(') {
        if let Some(end_idx) = rest.find(')') {
            let digits: String = rest[..end_idx]
                .chars()
                .filter(|c| c.is_ascii_digit())
                .collect();
            if let Ok(n) = digits.parse::<u32>() {
                return n;
            }
        }
    }
    0
}

/// Generate a crisp 24x24 RGBA red notification badge with white outline and digit/plus
#[cfg(target_os = "windows")]
fn create_unread_badge_icon(count: u32) -> Image<'static> {
    let size: u32 = 24;
    let mut rgba = vec![0u8; (size * size * 4) as usize];
    let center = (size as f32 - 1.0) / 2.0;
    let outer_r = 11.2f32;
    let inner_r = 9.4f32;

    for y in 0..size {
        for x in 0..size {
            let dx = x as f32 - center;
            let dy = y as f32 - center;
            let dist = (dx * dx + dy * dy).sqrt();
            let idx = ((y * size + x) * 4) as usize;

            if dist <= inner_r {
                rgba[idx] = 255;
                rgba[idx + 1] = 48;
                rgba[idx + 2] = 64;
                rgba[idx + 3] = 255;
            } else if dist <= outer_r {
                let alpha = ((outer_r - dist).clamp(0.0, 1.0) * 255.0) as u8;
                rgba[idx] = 255;
                rgba[idx + 1] = 255;
                rgba[idx + 2] = 255;
                rgba[idx + 3] = if dist <= outer_r - 0.8 { 255 } else { alpha };
            }
        }
    }

    let glyph: [u8; 7] = match count {
        1 => [0b00100, 0b01100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
        2 => [0b01110, 0b10001, 0b00001, 0b00110, 0b01000, 0b10000, 0b11111],
        3 => [0b01110, 0b10001, 0b00001, 0b00110, 0b00001, 0b10001, 0b01110],
        4 => [0b00010, 0b00110, 0b01010, 0b10010, 0b11111, 0b00010, 0b00010],
        5 => [0b11111, 0b10000, 0b11110, 0b00001, 0b00001, 0b10001, 0b01110],
        6 => [0b01110, 0b10000, 0b11110, 0b10001, 0b10001, 0b10001, 0b01110],
        7 => [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b01000, 0b01000],
        8 => [0b01110, 0b10001, 0b10001, 0b01110, 0b10001, 0b10001, 0b01110],
        9 => [0b01110, 0b10001, 0b10001, 0b01111, 0b00001, 0b00001, 0b01110],
        _ => [0b00000, 0b00100, 0b00100, 0b11111, 0b00100, 0b00100, 0b00000],
    };

    let ox = 7u32;
    let oy = 5u32;
    for (row, bits) in glyph.iter().enumerate() {
        for col in 0..5u32 {
            if (bits >> (4 - col)) & 1 == 1 {
                for dy in 0..2u32 {
                    for dx in 0..2u32 {
                        let px = ox + col * 2 + dx;
                        let py = oy + (row as u32) * 2 + dy;
                        if px < size && py < size {
                            let idx = ((py * size + px) * 4) as usize;
                            rgba[idx] = 255;
                            rgba[idx + 1] = 255;
                            rgba[idx + 2] = 255;
                            rgba[idx + 3] = 255;
                        }
                    }
                }
            }
        }
    }

    Image::new_owned(rgba, size, size)
}

fn update_unread_state(window: &WebviewWindow, count: u32) {
    let title = if count > 0 {
        format!("({}) iMess — Instagram Direct", count)
    } else {
        "iMess — Instagram Direct".to_string()
    };
    let _ = window.set_title(&title);

    #[cfg(target_os = "windows")]
    {
        if count > 0 {
            let _ = window.set_overlay_icon(Some(create_unread_badge_icon(count)));
        } else {
            let _ = window.set_overlay_icon(None);
        }
    }

    if let Some(tray) = window.app_handle().tray_by_id(TRAY_ID) {
        let tip = if count > 0 {
            format!("iMess — {} tin nhắn chưa đọc", count)
        } else {
            "iMess — Instagram Direct".to_string()
        };
        let _ = tray.set_tooltip(Some(tip.as_str()));
    }
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[tauri::command]
fn open_external(url: String) {
    let cleaned = clean_external_url(&url);
    let _ = open::that(&cleaned);
}

#[tauri::command]
fn set_unread_count(window: WebviewWindow, count: u32) {
    update_unread_state(&window, count);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }))
        .invoke_handler(tauri::generate_handler![open_external, set_unread_count])
        .setup(|app| {
            let inbox_url = Url::parse(INSTAGRAM_INBOX_URL)
                .expect("Invalid Instagram Direct URL");

            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(inbox_url))
                .title("iMess — Instagram Direct")
                .inner_size(1160.0, 780.0)
                .min_inner_size(460.0, 580.0)
                .center()
                .resizable(true)
                .initialization_script(INJECT_JS)
                .on_navigation(|url| handle_navigation(url))
                .on_document_title_changed(|win, title| {
                    let unread = parse_unread_from_title(&title);
                    update_unread_state(&win, unread);
                })
                .build()?;

            // Hide to system tray when user clicks X
            let win_clone = window.clone();
            window.on_window_event(move |event| {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = win_clone.hide();
                }
            });

            // Build System Tray Menu
            let show_i = MenuItem::with_id(app, "show", "Mở iMess", true, None::<&str>)?;
            let inbox_i = MenuItem::with_id(app, "inbox", "Về Hộp thư đến (Direct)", true, None::<&str>)?;
            let sep1 = PredefinedMenuItem::separator(app)?;
            let sidebar_i = MenuItem::with_id(app, "toggle_sidebar", "Ẩn / Hiện thanh điều hướng (Ctrl+H)", true, None::<&str>)?;
            let blur_i = MenuItem::with_id(app, "toggle_blur", "Bật / Tắt làm mờ riêng tư (Ctrl+B)", true, None::<&str>)?;
            let settings_i = MenuItem::with_id(app, "settings", "Cài đặt iMess (Ctrl+,)", true, None::<&str>)?;
            let sep2 = PredefinedMenuItem::separator(app)?;
            let reload_i = MenuItem::with_id(app, "reload", "Tải lại trang (F5)", true, None::<&str>)?;
            let quit_i = MenuItem::with_id(app, "quit", "Thoát hoàn toàn", true, None::<&str>)?;

            let tray_menu = Menu::with_items(
                app,
                &[
                    &show_i,
                    &inbox_i,
                    &sep1,
                    &sidebar_i,
                    &blur_i,
                    &settings_i,
                    &sep2,
                    &reload_i,
                    &quit_i,
                ],
            )?;

            let mut tray_builder = TrayIconBuilder::with_id(TRAY_ID)
                .tooltip("iMess — Instagram Direct")
                .menu(&tray_menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => show_main_window(app),
                    "inbox" => {
                        show_main_window(app);
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.eval("window.location.href = 'https://www.instagram.com/direct/inbox/';");
                        }
                    }
                    "toggle_sidebar" => {
                        show_main_window(app);
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.eval("window.__imess && window.__imess.toggleSidebar();");
                        }
                    }
                    "toggle_blur" => {
                        show_main_window(app);
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.eval("window.__imess && window.__imess.toggleBlur();");
                        }
                    }
                    "settings" => {
                        show_main_window(app);
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.eval("window.__imess && window.__imess.openSettings();");
                        }
                    }
                    "reload" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.eval("window.location.reload();");
                        }
                    }
                    "quit" => {
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }

            tray_builder.build(app)?;

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running iMess application");
}
