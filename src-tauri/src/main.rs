#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use multiplexity_backend::{HostHooks, HostNotification};
use std::{
    path::PathBuf,
    sync::{
        Arc, mpsc,
        atomic::{AtomicI64, Ordering},
    },
    time::Duration,
};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_notification::NotificationExt;
use tokio_util::sync::CancellationToken;

fn open_external(url: &str) -> std::io::Result<()> {
    open::that_detached(url)
}

/// Alerts shown while the window was in the background; cleared when it regains focus.
static MISSED: AtomicI64 = AtomicI64::new(0);

/// Shows one OS banner. Text comes only from the backend's generic title and category.
fn notify_hook(app: tauri::AppHandle) -> Arc<dyn Fn(&HostNotification) + Send + Sync> {
    Arc::new(move |notice: &HostNotification| {
        let window = app.get_webview_window("main");
        // No window, or a focus read error, counts as in the background.
        let focused = window
            .as_ref()
            .and_then(|window| window.is_focused().ok())
            .unwrap_or(false);
        if notice.only_when_unfocused && focused {
            return;
        }
        if let Err(error) = app
            .notification()
            .builder()
            .title(&notice.title)
            .body(&notice.category)
            .show()
        {
            eprintln!("OS notification failed: {error}");
            return;
        }
        if focused {
            return;
        }
        let missed = MISSED.fetch_add(1, Ordering::Relaxed) + 1;
        if let Some(window) = window {
            // set_badge_count works on macOS only; Windows gets a taskbar flash without an overlay icon.
            #[cfg(target_os = "macos")]
            let _ = window.set_badge_count(Some(missed));
            #[cfg(windows)]
            let _ = window.request_user_attention(Some(tauri::UserAttentionType::Informational));
            #[cfg(not(any(target_os = "macos", windows)))]
            let _ = (window, missed);
        }
    })
}

fn clear_badge(app: &tauri::AppHandle) {
    MISSED.store(0, Ordering::Relaxed);
    #[cfg(target_os = "macos")]
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_badge_count(None);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

fn is_safe_external_popup(url: &tauri::Url) -> bool {
    const ALLOWED_DOCS: [&str; 5] = [
        "https://platform.openai.com/api-keys",
        "https://platform.claude.com/settings/keys",
        "https://developers.openai.com/codex/auth",
        "https://kiro.dev/docs/cli/authentication/",
        "https://antigravity.google/docs/cli/install/",
    ];
    if ALLOWED_DOCS.contains(&url.as_str()) {
        return true;
    }
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    let clean = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = clean.parse::<std::net::IpAddr>() {
        return match ip {
            std::net::IpAddr::V4(v4) => {
                !v4.is_loopback() && !v4.is_link_local() && !v4.is_unspecified()
            }
            std::net::IpAddr::V6(v6) => !v6.is_loopback() && !v6.is_unspecified(),
        };
    }
    !clean.eq_ignore_ascii_case("localhost") && !clean.to_ascii_lowercase().ends_with(".localhost")
}

fn frontend_directory(app: &tauri::App) -> Result<PathBuf, Box<dyn std::error::Error>> {
    if cfg!(debug_assertions) {
        Ok(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../dist/client"))
    } else {
        Ok(app.path().resource_dir()?.join("frontend"))
    }
}

fn run() -> Result<(), Box<dyn std::error::Error>> {
    let smoke = std::env::args().any(|value| value == "--smoke-test");
    let shutdown = CancellationToken::new();
    let setup_shutdown = shutdown.clone();
    let application = tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .setup(move |app| {
            let hooks = HostHooks {
                external_open: Some(open_external),
                notify: Some(notify_hook(app.handle().clone())),
            };
            let data_dir = if smoke {
                PathBuf::from(
                    std::env::var_os("MULTIPLEXITY_SMOKE_DATA_DIR")
                        .ok_or("Smoke data directory is required")?,
                )
            } else {
                app.path().app_data_dir()?
            };
            let frontend_dir = frontend_directory(app)?;
            if !frontend_dir.join("index.html").is_file() {
                return Err("Frontend build is missing. Run npm run build:web first.".into());
            }
            let (ready, receiver) = mpsc::channel();
            let worker_shutdown = setup_shutdown.clone();
            std::thread::Builder::new()
                .name("multiplexity-backend".into())
                .spawn(move || {
                    let runtime = tokio::runtime::Builder::new_multi_thread()
                        .enable_all()
                        .build();
                    match runtime {
                        Ok(runtime) => {
                            if let Err(error) =
                                runtime.block_on(multiplexity_backend::serve_with_host(
                                    data_dir,
                                    frontend_dir,
                                    0,
                                    ready,
                                    worker_shutdown,
                                    hooks,
                                ))
                            {
                                eprintln!("Backend stopped: {error}");
                            }
                        }
                        Err(_) => eprintln!("Backend runtime could not start."),
                    }
                })?;
            let origin = receiver
                .recv_timeout(Duration::from_secs(30))
                .map_err(|_| "Backend startup timed out; inspect the application log.")?;
            let url = format!("{origin}/login").parse()?;
            let allowed_origin = origin.clone();
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("Multiplexity")
                .inner_size(1440.0, 960.0)
                .min_inner_size(1024.0, 680.0)
                .devtools(cfg!(debug_assertions))
                .on_navigation(move |url| url.origin().ascii_serialization() == allowed_origin)
                .on_new_window(|url, _features| {
                    if is_safe_external_popup(&url) {
                        let _ = open::that_detached(url.as_str());
                    }
                    tauri::webview::NewWindowResponse::Deny
                })
                .on_permission_request(|_webview, kind| match kind {
                    tauri::webview::PermissionKind::ClipboardRead => {
                        tauri::webview::PermissionResponse::Allow
                    }
                    _ => tauri::webview::PermissionResponse::Deny,
                })
                .build()?;
            if smoke {
                println!("MULTIPLEXITY_DESKTOP_READY {origin}");
            }
            Ok(())
        })
        .build(tauri::generate_context!())?;
    application.run(move |app, event| {
        if let tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::Focused(true),
            ..
        } = &event
            && label == "main"
        {
            clear_badge(app);
        }
        if matches!(
            event,
            tauri::RunEvent::Exit | tauri::RunEvent::ExitRequested { .. }
        ) {
            shutdown.cancel();
        }
    });
    Ok(())
}

fn main() {
    if let Err(error) = run() {
        eprintln!("Multiplexity startup failed: {error}");
        std::process::exit(1);
    }
}
