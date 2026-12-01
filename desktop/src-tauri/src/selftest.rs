//! Debug builds only: runs a script of steps against the running app (REQ_SELFTEST=<steps file>), for testing on a
//! Mac with no one at the keyboard. Each line is one step:
//!   wait <ms>
//!   js <strip|active|N|label> <code>     runs code in the strip, the active tab, the Nth tab (1-based) or a webview
//!   print <strip|active|N|label> <code>  the same, and prints the result
//!   shot <name>   writes <dir>/<name>.want and waits for <dir>/<name>.png (taken from outside)
//!   state         prints the tabs
//!   size <w> <h>  resizes the window
//!   close         closes the window as its close button does
//! Webviews also stop pausing while the window is covered or the screen is locked, so screenshots show the pages.

use std::{fs, path::PathBuf, thread, time::Duration};

use tauri::{AppHandle, Manager};

use crate::{label, tabs, STRIP, WINDOW};

pub fn start(app: &AppHandle) {
    let Some(steps) = std::env::var_os("REQ_SELFTEST").map(PathBuf::from) else { return };
    let app = app.clone();
    thread::spawn(move || {
        let dir = steps.parent().unwrap().to_path_buf();
        let text = fs::read_to_string(&steps).unwrap_or_default();
        for line in text.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#')) {
            keep_painting(&app);
            let (cmd, rest) = line.split_once(' ').unwrap_or((line, ""));
            eprintln!("STEP {line}");
            match cmd {
                "wait" => thread::sleep(Duration::from_millis(rest.parse().unwrap_or(500))),
                "js" | "print" => {
                    let (target, code) = rest.split_once(' ').unwrap_or((rest, ""));
                    let label = match target {
                        "strip" => Some(STRIP.to_string()),
                        "active" => tabs(&app).active.map(label),
                        other => match other.parse::<usize>() {
                            Ok(n) => tabs(&app).list.get(n - 1).map(|t| label(t.id)),
                            Err(_) => Some(other.to_string()),
                        },
                    };
                    match label.and_then(|l| app.get_webview(&l)) {
                        Some(v) if cmd == "print" => {
                            let _ = v.eval_with_callback(code, |r| eprintln!("PRINT {r}"));
                        }
                        Some(v) => {
                            let _ = v.eval(code);
                        }
                        None => eprintln!("STEP no webview {target}"),
                    }
                }
                "shot" => {
                    let png = dir.join(format!("{rest}.png"));
                    let _ = fs::remove_file(&png);
                    let _ = fs::write(dir.join(format!("{rest}.want")), "");
                    for _ in 0..100 {
                        if png.exists() {
                            break;
                        }
                        thread::sleep(Duration::from_millis(200));
                    }
                }
                "size" => {
                    let (w, h) = rest.split_once(' ').unwrap_or(("1440", "900"));
                    if let (Some(win), Ok(w), Ok(h)) = (app.get_window(WINDOW), w.parse::<f64>(), h.parse::<f64>()) {
                        let _ = win.set_size(tauri::LogicalSize::new(w, h));
                    }
                }
                "close" => {
                    if let Some(win) = app.get_window(WINDOW) {
                        let _ = win.close();
                    }
                }
                "visible" => {
                    let v = app.get_window(WINDOW).and_then(|w| w.is_visible().ok());
                    eprintln!("VISIBLE {v:?}");
                }
                "link" => match tauri::Url::parse(rest) {
                    Ok(url) => super::open_links(&app, vec![url]),
                    Err(e) => eprintln!("STEP bad link {e}"),
                },
                "find" => super::find(&app),
                "state" => {
                    let t = tabs(&app);
                    for x in &t.list {
                        let url = app.get_webview(&label(x.id)).and_then(|v| v.url().ok()).map(|u| u.to_string());
                        eprintln!("TAB {} active={} title={:?} url={:?}", x.id, t.active == Some(x.id), x.title, url);
                    }
                }
                _ => eprintln!("STEP unknown {line}"),
            }
        }
        eprintln!("STEP done");
    });
}

#[link(name = "objc")]
extern "C" {
    fn sel_registerName(name: *const std::ffi::c_char) -> *mut std::ffi::c_void;
    fn objc_msgSend();
}

/// WKWebView stops drawing while its window is covered or the screen is locked (_windowOcclusionDetectionEnabled).
fn keep_painting(app: &AppHandle) {
    let Some(win) = app.get_window(WINDOW) else { return };
    for v in win.webviews() {
        let _ = v.with_webview(|w| unsafe {
            let send: extern "C" fn(*mut std::ffi::c_void, *mut std::ffi::c_void, bool) =
                std::mem::transmute(objc_msgSend as *const ());
            send(w.inner(), sel_registerName(c"_setWindowOcclusionDetectionEnabled:".as_ptr()), false);
        });
    }
}
