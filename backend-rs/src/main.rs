mod clipboard;
mod clipboard_guard;
mod data_contract;
mod domain;
mod file_clipboard;
mod http_util;
mod image_codec;
mod image_http;
mod image_store;
mod legacy_import;
mod migrations;
mod model;
mod server;
mod service;
mod store;

#[cfg(test)]
mod test_support;

use crate::service::ClipboardHistoryService;
use crate::store::Store;
use std::env;
use std::path::PathBuf;
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

fn main() {
    if let Err(error) = run() {
        eprintln!("[clipboard-history-backend] fatal {error}");
        std::process::exit(1);
    }
}

fn run() -> Result<(), String> {
    let data_dir = required_env_path("FW_APP_DATA_DIR")?;
    let token = env::var("FW_APP_SESSION_TOKEN").unwrap_or_default();
    if token.trim().is_empty() {
        return Err("FW_APP_SESSION_TOKEN 未设置".to_string());
    }

    let output_dir = data_contract::output_images_dir(&data_dir);
    let service = Arc::new(Mutex::new(ClipboardHistoryService::warmup(
        Store::new(data_dir),
        output_dir,
    )?));
    let output_dir = service
        .lock()
        .map_err(|_| "剪贴板历史服务锁定失败".to_string())?
        .output_root()
        .to_path_buf();
    start_monitor(service.clone());
    let image_base_url = image_http::start_image_server(output_dir, token.clone())?;
    let url = server::start_server(service, token)?;
    println!(
        "{}",
        serde_json::json!({
            "type": "ready",
            "ipc": {
                "mode": "direct",
                "transport": "local-websocket",
                "url": url,
                "imageBaseUrl": image_base_url,
                "protocolVersion": 1
            }
        })
    );

    loop {
        std::thread::park();
    }
}

fn required_env_path(name: &str) -> Result<PathBuf, String> {
    let value = env::var(name).map_err(|_| format!("{name} 未设置"))?;
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(format!("{name} 未设置"));
    }
    Ok(PathBuf::from(trimmed))
}

fn start_monitor(service: Arc<Mutex<ClipboardHistoryService>>) {
    if os_monitor_disabled() {
        return;
    }
    std::thread::spawn(move || {
        // 发送端由监控线程持有：当前仅用 recv_timeout 承担等待；
        // 后续接入停机流程时把发送端交给主线程即可取消等待。
        let (_shutdown_tx, shutdown_rx) = mpsc::channel::<()>();
        loop {
            let wait_ms = {
                if let Ok(mut svc) = service.lock() {
                    let settings = svc.settings();
                    svc.poll_clipboard_once();
                    settings.poll_interval.max(200)
                } else {
                    1000
                }
            };
            match shutdown_rx.recv_timeout(Duration::from_millis(wait_ms)) {
                Ok(()) | Err(mpsc::RecvTimeoutError::Disconnected) => break,
                Err(mpsc::RecvTimeoutError::Timeout) => {}
            }
        }
    });
}

/// 隔离沙箱开关：显式设置为 1 时跳过 OS 剪贴板轮询，避免测试触碰宿主机真实剪贴板。
/// 未设置或取其他值时保持原有的轮询行为。
fn os_monitor_disabled() -> bool {
    monitor_disabled_value(env::var("CLIPBOARD_HISTORY_DISABLE_OS_MONITOR").ok().as_deref())
}

fn monitor_disabled_value(value: Option<&str>) -> bool {
    value.map(str::trim) == Some("1")
}

#[cfg(test)]
mod tests {
    use super::monitor_disabled_value;

    #[test]
    fn only_explicit_one_disables_os_monitor() {
        assert!(monitor_disabled_value(Some("1")));
        assert!(monitor_disabled_value(Some(" 1 ")));
        assert!(!monitor_disabled_value(Some("0")));
        assert!(!monitor_disabled_value(Some("true")));
        assert!(!monitor_disabled_value(Some("")));
        assert!(!monitor_disabled_value(None));
    }
}
