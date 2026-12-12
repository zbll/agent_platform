use std::sync::Mutex;
use std::time::Duration;

use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;

/// 持有的 sidecar 子进程句柄，应用退出时终止，避免留下孤儿进程。
struct Sidecar(Mutex<Option<CommandChild>>);

/// 桌面壳入口：
/// 1. 生成随机握手 token，让 sidecar 监听临时端口（`AGENT_PORT=0`，不与他人占用的 8765 冲突）；
/// 2. 从 sidecar 输出里读出实际 WS 地址；
/// 3. 把地址与 token 一起注入 WebView（早于页面脚本执行）；
/// 4. 转发 sidecar stdout/stderr，退出时杀掉子进程。
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .setup(|app| {
            let token = uuid::Uuid::new_v4().to_string();

            let (mut rx, child) = app
                .shell()
                .sidecar("agent-core")?
                .env("AGENT_WS_TOKEN", token.clone())
                .env("AGENT_PORT", "0")
                .spawn()?;
            let _ = app.manage(Sidecar(Mutex::new(Some(child))));

            // 等待 sidecar 打印 `[core] ws://127.0.0.1:<port>`；超时则放弃启动窗口。
            let ws_url = tauri::async_runtime::block_on(async {
                tokio::time::timeout(Duration::from_secs(15), async {
                    while let Some(event) = rx.recv().await {
                        match event {
                            CommandEvent::Stdout(line) => {
                                let text = String::from_utf8_lossy(&line).to_string();
                                println!("[core] {text}");
                                if let Some(url) =
                                    text.split_whitespace().find(|w| w.starts_with("ws://"))
                                {
                                    return Some(url.to_string());
                                }
                            }
                            CommandEvent::Stderr(line) => {
                                eprintln!("[core] {}", String::from_utf8_lossy(&line));
                            }
                            _ => {}
                        }
                    }
                    None
                })
                .await
                .ok()
                .flatten()
            });

            // 继续把后续输出转发到壳的 stdout/stderr，便于调试。
            tauri::async_runtime::spawn(async move {
                while let Some(event) = rx.recv().await {
                    match event {
                        CommandEvent::Stdout(line) => {
                            println!("[core] {}", String::from_utf8_lossy(&line));
                        }
                        CommandEvent::Stderr(line) => {
                            eprintln!("[core] {}", String::from_utf8_lossy(&line));
                        }
                        _ => {}
                    }
                }
            });

            let ws_url = ws_url.ok_or("sidecar 未在 15s 内报告 WS 地址")?;
            let init = format!(
                "window.__AGENT_WS_URL__ = {}; window.__AGENT_WS_TOKEN__ = {};",
                serde_json::to_string(&ws_url)?,
                serde_json::to_string(&token)?
            );
            WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .title("Agent Platform")
                .inner_size(1200.0, 800.0)
                .min_inner_size(800.0, 600.0)
                .decorations(false)
                .initialization_script(&init)
                .build()?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("构建 Tauri 应用失败")
        .run(|app_handle, event| {
            if let RunEvent::Exit = event {
                if let Some(state) = app_handle.try_state::<Sidecar>() {
                    if let Ok(mut guard) = state.0.lock() {
                        if let Some(child) = guard.take() {
                            let _ = child.kill();
                        }
                    }
                }
            }
        });
}
