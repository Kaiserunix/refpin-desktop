use tauri::{Runtime, WebviewWindow};

#[cfg(any(windows, test))]
fn colorref(r: u8, g: u8, b: u8) -> u32 {
    u32::from_le_bytes([r, g, b, 0])
}

#[cfg(any(windows, test))]
fn theme_attributes(theme: &str) -> (u32, u32, u32) {
    match theme {
        "dark" => (1, colorref(47, 45, 42), colorref(20, 19, 18)),
        "sepia" => (0, colorref(226, 218, 204), colorref(243, 237, 226)),
        _ => (0, colorref(229, 227, 223), colorref(247, 246, 243)),
    }
}

#[cfg(windows)]
pub(crate) fn apply_window_chrome<R: Runtime>(window: &WebviewWindow<R>, theme: &str) {
    use std::ffi::c_void;

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: *mut c_void,
            attr: u32,
            value: *const c_void,
            size: u32,
        ) -> i32;
    }

    const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;
    const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
    const DWMWA_BORDER_COLOR: u32 = 34;
    const DWMWA_CAPTION_COLOR: u32 = 35;
    const DWMWCP_DONOTROUND: u32 = 1;

    let Ok(hwnd) = window.hwnd() else { return };
    let (dark, border, caption) = theme_attributes(theme);
    for (attribute, value) in [
        (DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND),
        (DWMWA_USE_IMMERSIVE_DARK_MODE, dark),
        (DWMWA_BORDER_COLOR, border),
        (DWMWA_CAPTION_COLOR, caption),
    ] {
        // Each attribute takes a four-byte value that stays live for this call.
        // Older Windows builds may reject individual attributes.
        unsafe {
            DwmSetWindowAttribute(
                hwnd.0,
                attribute,
                (&raw const value).cast(),
                size_of::<u32>() as u32,
            );
        }
    }
}

#[cfg(not(windows))]
pub(crate) fn apply_window_chrome<R: Runtime>(_window: &WebviewWindow<R>, _theme: &str) {}

#[tauri::command]
pub(crate) fn window_set_chrome_theme<R: Runtime>(window: WebviewWindow<R>, theme: String) {
    apply_window_chrome(&window, &theme);
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, INVOKE_KEY};

    #[test]
    fn colorref_places_red_in_the_low_byte() {
        assert_eq!(colorref(0x12, 0x34, 0x56), 0x00563412);
    }

    #[test]
    fn themes_match_refpin_palette_and_dark_mode() {
        assert_eq!(theme_attributes("light"), (0, 0xdfe3e5, 0xf3f6f7));
        assert_eq!(theme_attributes("sepia"), (0, 0xccdae2, 0xe2edf3));
        assert_eq!(theme_attributes("dark"), (1, 0x2a2d2f, 0x121314));
        assert_eq!(theme_attributes("unknown"), theme_attributes("light"));
    }

    #[test]
    fn chrome_command_accepts_the_adapter_payload() {
        let app = mock_builder()
            .invoke_handler(tauri::generate_handler![window_set_chrome_theme])
            .build(mock_context(noop_assets()))
            .unwrap();
        let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let response = get_ipc_response(
            &window,
            tauri::webview::InvokeRequest {
                cmd: "window_set_chrome_theme".into(),
                callback: tauri::ipc::CallbackFn(0),
                error: tauri::ipc::CallbackFn(1),
                url: if cfg!(any(windows, target_os = "android")) {
                    "http://tauri.localhost"
                } else {
                    "tauri://localhost"
                }
                .parse()
                .unwrap(),
                body: tauri::ipc::InvokeBody::Json(json!({"theme": "dark"})),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.into(),
            },
        )
        .unwrap();
        response.deserialize::<()>().unwrap();
    }
}
