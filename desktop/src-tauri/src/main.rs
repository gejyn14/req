//! req desktop: one window, a tab strip on top (a small page in the app) and one webview per tab that opens the
//! server's pages. Every page and all business logic come from the server; the app only keeps tabs, the server
//! address and downloads.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(all(debug_assertions, target_os = "macos"))]
mod selftest;

use std::{
    collections::{HashMap, VecDeque},
    fs, io,
    net::TcpStream,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex, MutexGuard,
    },
    thread,
    time::Duration,
};

use tauri::{
    ipc::CapabilityBuilder,
    webview::{DownloadEvent, NewWindowResponse, PageLoadEvent, WebviewBuilder},
    window::WindowBuilder,
    AppHandle, LogicalPosition, LogicalSize, Manager, Rect, RunEvent, Url, Webview, WebviewUrl, Window, WindowEvent,
    Wry,
};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use tauri_plugin_notification::NotificationExt;

/// What people call the app: the window, the macOS menu and an empty tab say it.
const APP_NAME: &str = "요구사항 관리";
const WINDOW: &str = "main";
const STRIP: &str = "strip";
const SETUP: &str = "setup";
#[cfg(windows)]
const TRAY: &str = "tray";
const STRIP_HEIGHT: f64 = 40.0;
/// Where the macOS window buttons sit in the strip: their left edge, and a top inset that centres them on the tabs.
#[cfg(target_os = "macos")]
const TRAFFIC_X: f64 = 16.0;
#[cfg(target_os = "macos")]
const TRAFFIC_Y: f64 = 22.0;
/// The server address, one line: in the app config dir once chosen, else a company preset beside the executable.
const SERVER_FILE: &str = "server.txt";
const PRESET_FILE: &str = "req-server.txt";
/// The open tabs for the next start: the active tab's index, then one `url<TAB>title` line per tab.
const TABS_FILE: &str = "tabs.txt";
const WINDOW_FILE: &str = "window.txt";
const PAGE_JS: &str = include_str!("page.js");
/// The server's sign-in page. A tab sent there (the session ended with the last run) keeps the page it was on.
const SIGN_IN: &str = "/login";

struct Tab {
    id: u32,
    title: String,
    /// The last known address. A restored tab gets its webview only when first selected.
    url: Url,
}

#[derive(Default)]
struct Tabs {
    server: Option<Url>,
    list: Vec<Tab>,
    active: Option<u32>,
    next: u32,
    setup: bool,
    /// The last saved download, for 폴더 열기.
    saved: Option<PathBuf>,
    /// Where each download goes; macOS does not say at the end.
    downloads: HashMap<String, PathBuf>,
    /// The unread notifications each tab's page reports.
    unread: HashMap<u32, u32>,
    /// The notes already shown as OS notifications; every tab of the user reports each one.
    notified: VecDeque<String>,
}

fn tabs(app: &AppHandle) -> MutexGuard<'_, Tabs> {
    app.state::<Mutex<Tabs>>().inner().lock().unwrap()
}

fn label(id: u32) -> String {
    format!("tab-{id}")
}

fn main() {
    let builder = tauri::Builder::default()
        // Starting the app again (a req:// link, the Start menu) brings the running one forward; the link itself
        // reaches it through the deep-link plugin.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| bring_forward(app)))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _, e| {
                    if e.state == ShortcutState::Pressed {
                        find(app);
                    }
                })
                .build(),
        )
        .manage(Mutex::new(Tabs::default()))
        .invoke_handler(tauri::generate_handler![tab_key, print_page, badge, os_notify, strip, server_get, server_set])
        .setup(|app| {
            start(app.handle())?;
            links(app.handle());
            // Another program may hold the keys already; the app works without them.
            let _ = app.global_shortcut().register(find_key());
            #[cfg(windows)]
            tray(app.handle())?;
            #[cfg(all(debug_assertions, target_os = "macos"))]
            selftest::start(app.handle());
            Ok(())
        });
    #[cfg(target_os = "macos")]
    let builder = builder.menu(mac_menu).on_menu_event(|app, e| match e.id().as_ref() {
        "server" => {
            let app = app.clone();
            thread::spawn(move || show_setup(&app));
        }
        "quit" => quit(app),
        _ => {}
    });
    builder.build(tauri::generate_context!()).expect("req").run(|app, event| match event {
        RunEvent::ExitRequested { .. } => {
            save_window(app);
            save_tabs(app);
        }
        // The Dock icon of a running app whose window was closed.
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => bring_forward(app),
        _ => {}
    });
}

/// Ctrl+Alt+K (⌃⌥K on a Mac), from any program: the app in front, in the search box of the tab in view.
fn find_key() -> Shortcut {
    Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyK)
}

fn quit(app: &AppHandle) {
    save_window(app);
    save_tabs(app);
    app.exit(0);
}

/// The window back in front: from the tray, the Dock, a second start of the app, a link or the shortcut.
fn bring_forward(app: &AppHandle) {
    if let Ok(w) = window(app) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn find(app: &AppHandle) {
    bring_forward(app);
    let active = tabs(app).active;
    if let Some(view) = active.and_then(|id| app.get_webview(&label(id))) {
        let _ = view.set_focus();
        let _ = view.eval("window.dispatchEvent(new Event('req:search'))");
    }
}

/// `req://<path>` opens that page of the server in a new tab, for example `req://items/123`.
fn links(app: &AppHandle) {
    // The installer registers the scheme too; this also covers an app copied rather than installed.
    #[cfg(windows)]
    let _ = app.deep_link().register_all();
    let handle = app.clone();
    app.deep_link().on_open_url(move |e| open_links(&handle, e.urls()));
    if let Ok(Some(urls)) = app.deep_link().get_current() {
        open_links(app, urls);
    }
}

fn open_links(app: &AppHandle, urls: Vec<Url>) {
    let app = app.clone();
    // Not on the event loop's thread: a webview made there waits on that same loop on Windows.
    thread::spawn(move || {
        bring_forward(&app);
        let Some(server) = tabs(&app).server.clone() else { return };
        for page in urls.iter().filter_map(|u| page_of(&server, u)) {
            let _ = open_tab(&app, page, None);
        }
    });
}

/// The server page a req:// link names, or nothing if it would lead anywhere else.
fn page_of(server: &Url, link: &Url) -> Option<Url> {
    if link.scheme() != "req" {
        return None;
    }
    let rest = link.as_str()["req:".len()..].trim_start_matches(['/', '\\']);
    let page = server.join(&format!("/{rest}")).ok()?;
    (page.origin() == server.origin()).then_some(page)
}

/// The tray icon on Windows, where a closed window leaves no taskbar button: click or 열기 to bring the window back,
/// 종료 to end the app.
#[cfg(windows)]
fn tray(app: &AppHandle) -> tauri::Result<()> {
    use tauri::{
        menu::{Menu, MenuItem},
        tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    };
    let menu = Menu::with_items(
        app,
        &[&MenuItem::with_id(app, "open", "열기", true, None::<&str>)?, &MenuItem::with_id(app, "quit", "종료", true, None::<&str>)?],
    )?;
    let mut tray = TrayIconBuilder::with_id(TRAY)
        .tooltip(APP_NAME)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id().as_ref() {
            "open" => bring_forward(app),
            "quit" => quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                bring_forward(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

fn start(app: &AppHandle) -> tauri::Result<()> {
    // On macOS the strip is the title bar, as in Notion: the window buttons sit in it, and the title is hidden.
    #[cfg(target_os = "macos")]
    let win = WindowBuilder::from_config(
        app,
        &tauri::utils::config::WindowConfig {
            label: WINDOW.into(),
            title_bar_style: tauri::TitleBarStyle::Overlay,
            hidden_title: true,
            traffic_light_position: Some(tauri::utils::config::LogicalPosition { x: TRAFFIC_X, y: TRAFFIC_Y }),
            ..Default::default()
        },
    )?;
    // On Windows too: no system frame, and the strip draws the minimize, maximize and close buttons at its right end.
    #[cfg(not(target_os = "macos"))]
    let win = WindowBuilder::new(app, WINDOW).decorations(false).shadow(true);
    let win = win.title(APP_NAME);
    let win = match window_place(app) {
        Some((at, size, max)) => win.inner_size(size.width, size.height).position(at.x, at.y).maximized(max),
        None => win.inner_size(1440.0, 900.0).center(),
    };
    let win = win
        .min_inner_size(720.0, 480.0)
        // The pages are light; a dark system theme would otherwise give light title text on the strip's colour.
        .theme(Some(tauri::Theme::Light))
        // The strip's colour (ui/app.css --surface-2), shown before the strip has drawn.
        .background_color(tauri::window::Color(238, 242, 246, 255));
    let win = win.build()?;
    // Tauri gives a frameless window its resize edges only when the window is made resizable after it is built.
    #[cfg(windows)]
    win.set_resizable(true)?;
    let (_, size) = content_bounds(&win)?;
    add_view(
        &win,
        page(STRIP, WebviewUrl::App("strip.html".into())),
        LogicalPosition::new(0.0, 0.0),
        LogicalSize::new(size.width, STRIP_HEIGHT),
    )?;
    let handle = app.clone();
    let was_max = AtomicBool::new(false);
    win.on_window_event(move |e| match e {
        WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
            layout(&handle);
            // The strip's maximize button becomes restore while the window fills the screen.
            if let Ok(max) = window(&handle).and_then(|w| w.is_maximized()) {
                if was_max.swap(max, Ordering::Relaxed) != max {
                    render(&handle);
                }
            }
        }
        // Closing keeps the app running so that notifications still arrive: in the tray on Windows, the Dock on a Mac.
        WindowEvent::CloseRequested { api, .. } => {
            save_window(&handle);
            save_tabs(&handle);
            api.prevent_close();
            if let Ok(w) = window(&handle) {
                let _ = w.hide();
            }
        }
        _ => {}
    });
    let Some(server) = read_server(app) else { return show_setup(app) };
    use_server(app, &server);
    let (active, saved) = read_tabs(app, &server);
    if saved.is_empty() {
        return open_tab(app, server, None);
    }
    let ids: Vec<u32> = {
        let mut t = tabs(app);
        saved
            .into_iter()
            .map(|(url, title)| {
                t.next += 1;
                let id = t.next;
                t.list.push(Tab { id, title, url });
                id
            })
            .collect()
    };
    select(app, ids[active.min(ids.len() - 1)])
}

/// What every webview of the app shares. Drops go to the page (attachments, imports), not to the app.
fn page(label: &str, url: WebviewUrl) -> WebviewBuilder<Wry> {
    WebviewBuilder::new(label, url).initialization_script(PAGE_JS).disable_drag_drop_handler()
}

fn tab_view(app: &AppHandle, id: u32, url: Url) -> WebviewBuilder<Wry> {
    let (nav, popup, titled, loaded, dl) = (app.clone(), app.clone(), app.clone(), app.clone(), app.clone());
    page(&label(id), WebviewUrl::External(url))
        .on_navigation(move |url| {
            if on_server(&nav, url) || matches!(url.scheme(), "about" | "blob" | "data") {
                return true;
            }
            open_outside(url);
            false
        })
        .on_new_window(move |url, _| {
            if on_server(&popup, &url) {
                let app = popup.clone();
                thread::spawn(move || open_tab(&app, url, Some(id)));
            } else {
                open_outside(&url);
            }
            NewWindowResponse::Deny
        })
        .on_document_title_changed(move |_, title| {
            if let Some(t) = tabs(&titled).list.iter_mut().find(|t| t.id == id) {
                t.title = title;
            }
            let app = titled.clone();
            thread::spawn(move || {
                render(&app);
                save_tabs(&app);
            });
        })
        .on_page_load(move |_, p| {
            if p.event() == PageLoadEvent::Finished {
                let app = loaded.clone();
                thread::spawn(move || save_tabs(&app));
            }
        })
        .on_download(move |_, event| download(&dl, event))
}

fn window(app: &AppHandle) -> tauri::Result<Window> {
    app.get_window(WINDOW).ok_or(tauri::Error::WindowNotFound)
}

fn add_view(
    win: &Window,
    view: WebviewBuilder<Wry>,
    pos: LogicalPosition<f64>,
    size: LogicalSize<f64>,
) -> tauri::Result<Webview> {
    let view = win.add_child(view, pos, size)?;
    #[cfg(windows)]
    raise_resize_edges(win);
    Ok(view)
}

/// A frameless window on Windows is resized through a thin child window over its edges that Tauri puts above the
/// webviews (tauri-runtime-wry undecorated_resizing.rs). A webview added later covers it, so it goes back on top.
#[cfg(windows)]
fn raise_resize_edges(win: &Window) {
    use std::ffi::c_void;
    #[link(name = "user32")]
    extern "system" {
        fn FindWindowExW(parent: *mut c_void, after: *mut c_void, class: *const u16, name: *const u16) -> *mut c_void;
        fn SetWindowPos(hwnd: *mut c_void, after: *mut c_void, x: i32, y: i32, cx: i32, cy: i32, flags: u32) -> i32;
    }
    const SWP_NOSIZE: u32 = 0x1;
    const SWP_NOMOVE: u32 = 0x2;
    const SWP_NOACTIVATE: u32 = 0x10;
    let Ok(parent) = win.hwnd() else { return };
    let class: Vec<u16> = "TAURI_DRAG_RESIZE_BORDERS\0".encode_utf16().collect();
    // SAFETY: plain Win32 calls on this window's own handles; a null `after` for SetWindowPos is HWND_TOP.
    unsafe {
        let edges = FindWindowExW(parent.0, std::ptr::null_mut(), class.as_ptr(), std::ptr::null());
        if !edges.is_null() {
            SetWindowPos(edges, std::ptr::null_mut(), 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE);
        }
    }
}

fn content_bounds(win: &Window) -> tauri::Result<(LogicalPosition<f64>, LogicalSize<f64>)> {
    let size = win.inner_size()?.to_logical::<f64>(win.scale_factor()?);
    Ok((LogicalPosition::new(0.0, STRIP_HEIGHT), LogicalSize::new(size.width, (size.height - STRIP_HEIGHT).max(0.0))))
}

fn layout(app: &AppHandle) {
    let Ok(win) = window(app) else { return };
    let Ok((pos, size)) = content_bounds(&win) else { return };
    for v in win.webviews() {
        let bounds = if v.label() == STRIP {
            Rect {
                position: LogicalPosition::new(0.0, 0.0).into(),
                size: LogicalSize::new(size.width, STRIP_HEIGHT).into(),
            }
        } else {
            Rect { position: pos.into(), size: size.into() }
        };
        let _ = v.set_bounds(bounds);
    }
}

fn open_tab(app: &AppHandle, url: Url, after: Option<u32>) -> tauri::Result<()> {
    let id = {
        let mut t = tabs(app);
        t.next += 1;
        let id = t.next;
        let at = after.and_then(|a| t.list.iter().position(|t| t.id == a)).map_or(t.list.len(), |i| i + 1);
        t.list.insert(at, Tab { id, title: String::new(), url });
        id
    };
    select(app, id)
}

fn new_tab(app: &AppHandle) -> tauri::Result<()> {
    let home = tabs(app).server.clone();
    home.map_or(Ok(()), |home| open_tab(app, home, None))
}

fn select(app: &AppHandle, id: u32) -> tauri::Result<()> {
    let Some(url) = tabs(app).list.iter().find(|t| t.id == id).map(|t| t.url.clone()) else { return Ok(()) };
    let win = window(app)?;
    let label = label(id);
    let view = match app.get_webview(&label) {
        Some(v) => v,
        None => {
            let (pos, size) = content_bounds(&win)?;
            add_view(&win, tab_view(app, id, url), pos, size)?
        }
    };
    view.show()?;
    for v in win.webviews() {
        if v.label() == SETUP {
            v.close()?;
        } else if v.label() != STRIP && v.label() != label {
            v.hide()?;
        }
    }
    view.set_focus()?;
    {
        let mut t = tabs(app);
        t.active = Some(id);
        t.setup = false;
    }
    render(app);
    save_tabs(app);
    Ok(())
}

fn close_tab(app: &AppHandle, id: u32) -> tauri::Result<()> {
    let (was_active, neighbor, home) = {
        let mut t = tabs(app);
        let Some(i) = t.list.iter().position(|t| t.id == id) else { return Ok(()) };
        t.list.remove(i);
        t.unread.remove(&id);
        let neighbor = t.list.get(i).or(t.list.last()).map(|t| t.id);
        (t.active == Some(id), neighbor, t.server.clone())
    };
    if let Some(v) = app.get_webview(&label(id)) {
        v.close()?;
    }
    show_badge(app, 0)?;
    match (neighbor, home) {
        // Closing the last tab leaves a fresh home page, not an empty window.
        (None, Some(home)) => open_tab(app, home, None),
        (Some(next), _) if was_active => select(app, next),
        _ => {
            render(app);
            save_tabs(app);
            Ok(())
        }
    }
}

fn show_setup(app: &AppHandle) -> tauri::Result<()> {
    tabs(app).setup = true;
    let win = window(app)?;
    let view = match app.get_webview(SETUP) {
        Some(v) => v,
        None => {
            let (pos, size) = content_bounds(&win)?;
            add_view(&win, page(SETUP, WebviewUrl::App("setup.html".into())), pos, size)?
        }
    };
    for v in win.webviews() {
        if v.label().starts_with("tab-") {
            v.hide()?;
        }
    }
    view.show()?;
    view.set_focus()?;
    render(app);
    Ok(())
}

/// Tells the strip what to draw, and the window title the active tab's.
fn render(app: &AppHandle) {
    let max = window(app).and_then(|w| w.is_maximized()).unwrap_or(false);
    let (state, title) = {
        let t = tabs(app);
        let list: Vec<String> = t
            .list
            .iter()
            .map(|x| format!("{{\"id\":{},\"title\":{},\"path\":{}}}", x.id, js(&x.title), js(x.url.path())))
            .collect();
        let active = t.active.filter(|_| !t.setup);
        let title = active.and_then(|a| t.list.iter().find(|x| x.id == a)).map(|x| x.title.clone()).unwrap_or_default();
        let state = format!(
            "{{\"tabs\":[{}],\"active\":{},\"server\":{},\"max\":{}}}",
            list.join(","),
            active.map_or("null".into(), |a| a.to_string()),
            t.server.is_some(),
            max
        );
        (state, title)
    };
    if let Some(strip) = app.get_webview(STRIP) {
        let _ = strip.eval(format!("render({state})"));
    }
    if let Ok(win) = window(app) {
        let _ = win.set_title(
            if title.trim().is_empty() { APP_NAME.to_string() } else { title }
                .as_str(),
        );
    }
}

fn notice(app: &AppHandle, text: &str, reveal: bool) {
    if let Some(strip) = app.get_webview(STRIP) {
        let _ = strip.eval(format!("notice({}, {reveal})", js(text)));
    }
}

/// A JavaScript string literal.
fn js(s: &str) -> String {
    let mut out = String::from('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if (c as u32) < 0x20 || c == '\u{2028}' || c == '\u{2029}' => {
                out.push_str(&format!("\\u{:04x}", c as u32))
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn on_server(app: &AppHandle, url: &Url) -> bool {
    tabs(app).server.as_ref().is_some_and(|s| s.origin() == url.origin())
}

fn open_outside(url: &Url) {
    if matches!(url.scheme(), "http" | "https" | "mailto") {
        let _ = tauri_plugin_opener::open_url(url.as_str(), None::<&str>);
    }
}

fn download(app: &AppHandle, event: DownloadEvent) -> bool {
    match event {
        DownloadEvent::Requested { url, destination } => {
            let Ok(dir) = app.path().download_dir() else { return false };
            let name = destination.file_name().map(PathBuf::from).unwrap_or_else(|| "download".into());
            *destination = unique(&dir, &name);
            tabs(app).downloads.insert(url.to_string(), destination.clone());
            true
        }
        DownloadEvent::Finished { url, path, success } => {
            let planned = tabs(app).downloads.remove(url.as_str());
            let path = path.or(planned);
            let name =
                path.as_deref().and_then(Path::file_name).map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            if success {
                tabs(app).saved = path;
                notice(app, &format!("내려받기 폴더에 저장했습니다: {name}"), true);
            } else {
                notice(app, &format!("내려받지 못했습니다: {name}"), false);
            }
            true
        }
        _ => true,
    }
}

fn unique(dir: &Path, name: &Path) -> PathBuf {
    let stem = name.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let ext = name.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    let mut path = dir.join(name);
    let mut n = 1;
    while path.exists() {
        path = dir.join(format!("{stem} ({n}){ext}"));
        n += 1;
    }
    path
}

#[tauri::command]
async fn tab_key(app: AppHandle, key: String, n: Option<usize>) -> Result<(), String> {
    let (ids, active) = {
        let t = tabs(&app);
        if t.setup {
            return Ok(());
        }
        (t.list.iter().map(|t| t.id).collect::<Vec<_>>(), t.active)
    };
    let at = active.and_then(|a| ids.iter().position(|&id| id == a)).unwrap_or(0);
    let len = ids.len().max(1);
    let r = match key.as_str() {
        "new" => new_tab(&app),
        "close" => active.map_or(Ok(()), |a| close_tab(&app, a)),
        "next" => ids.get((at + 1) % len).map_or(Ok(()), |&id| select(&app, id)),
        "prev" => ids.get((at + len - 1) % len).map_or(Ok(()), |&id| select(&app, id)),
        // Ctrl+9 is the last tab, as in a browser.
        "nth" => match n {
            Some(9) => ids.last(),
            Some(n) => ids.get(n.wrapping_sub(1)),
            None => None,
        }
        .map_or(Ok(()), |&id| select(&app, id)),
        _ => Ok(()),
    };
    r.map_err(|e| e.to_string())
}

/// WKWebView ignores `window.print()`, so on a Mac the page asks the app for the print dialog (page.js).
#[tauri::command]
async fn print_page(webview: Webview) -> Result<(), String> {
    webview.print().map_err(|e| e.to_string())
}

/// The page's unread notifications. The tabs of one user report the same ones, so the badge shows the most any tab has.
#[tauri::command]
async fn badge(app: AppHandle, webview: Webview, count: u32) -> Result<(), String> {
    let Some(id) = webview.label().strip_prefix("tab-").and_then(|n| n.parse::<u32>().ok()) else { return Ok(()) };
    let before = {
        let mut t = tabs(&app);
        let before = t.unread.values().copied().max().unwrap_or(0);
        t.unread.insert(id, count);
        before
    };
    show_badge(&app, before).map_err(|e| e.to_string())
}

/// The Dock's number on a Mac, a red dot on the taskbar button on Windows. More unread than `before` while the window is
/// in the background also bounces the Dock icon or flashes the taskbar button.
fn show_badge(app: &AppHandle, before: u32) -> tauri::Result<()> {
    let Some(win) = app.get_window(WINDOW) else { return Ok(()) };
    let count = tabs(app).unread.values().copied().max().unwrap_or(0);
    #[cfg(target_os = "macos")]
    win.set_badge_count((count > 0).then_some(i64::from(count)))?;
    #[cfg(target_os = "windows")]
    {
        let dot = red_dot();
        win.set_overlay_icon((count > 0).then(|| tauri::image::Image::new(&dot, 16, 16)))?;
    }
    #[cfg(windows)]
    if let Some(tray) = app.tray_by_id(TRAY) {
        let tip = if count > 0 { format!("{APP_NAME} · 읽지 않은 알림 {count}건") } else { APP_NAME.to_string() };
        tray.set_tooltip(Some(tip))?;
    }
    if count > before && !win.is_focused()? {
        win.request_user_attention(Some(tauri::UserAttentionType::Informational))?;
    }
    Ok(())
}

/// An OS notification for a page: the web's own Notification is refused in the app's webviews. Only while the window
/// is in the background, and once per note however many tabs report it.
#[tauri::command]
async fn os_notify(app: AppHandle, title: String, body: String, tag: String) -> Result<(), String> {
    if window(&app).and_then(|w| w.is_focused()).unwrap_or(false) {
        return Ok(());
    }
    {
        let mut t = tabs(&app);
        if t.notified.contains(&tag) {
            return Ok(());
        }
        if t.notified.len() >= 200 {
            t.notified.pop_front();
        }
        t.notified.push_back(tag);
    }
    app.notification().builder().title(title).body(body).show().map_err(|e| e.to_string())
}

#[cfg(target_os = "windows")]
fn red_dot() -> Vec<u8> {
    let mut rgba = Vec::with_capacity(16 * 16 * 4);
    for y in 0..16 {
        for x in 0..16 {
            let (dx, dy) = (x as f32 - 7.5, y as f32 - 7.5);
            let alpha = (7.5 - (dx * dx + dy * dy).sqrt()).clamp(0.0, 1.0);
            rgba.extend_from_slice(&[0xd9, 0x30, 0x25, (alpha * 255.0) as u8]);
        }
    }
    rgba
}

#[tauri::command]
async fn strip(app: AppHandle, action: String, id: Option<u32>) -> Result<(), String> {
    let r = match (action.as_str(), id) {
        ("select", Some(id)) => select(&app, id),
        ("close", Some(id)) => close_tab(&app, id),
        ("new", _) => new_tab(&app),
        // The menu, back and forward buttons beside the window buttons act on the tab in view.
        ("side", _) => on_active(&app, "window.dispatchEvent(new Event('req:toggle-side'))"),
        ("back", _) => on_active(&app, "history.back()"),
        ("forward", _) => on_active(&app, "history.forward()"),
        // The window buttons the strip draws where the system has no frame (Windows).
        ("minimize", _) => window(&app).and_then(|w| w.minimize()),
        ("maximize", _) => window(&app).and_then(|w| if w.is_maximized()? { w.unmaximize() } else { w.maximize() }),
        ("quit", _) => window(&app).and_then(|w| w.close()),
        ("server", _) => show_setup(&app),
        ("reveal", _) => {
            if let Some(p) = tabs(&app).saved.clone() {
                let _ = tauri_plugin_opener::reveal_item_in_dir(p);
            }
            Ok(())
        }
        _ => {
            render(&app);
            Ok(())
        }
    };
    r.map_err(|e| e.to_string())
}

fn on_active(app: &AppHandle, js: &str) -> tauri::Result<()> {
    let active = tabs(app).active;
    match active.and_then(|id| app.get_webview(&label(id))) {
        Some(view) => view.eval(js),
        None => Ok(()),
    }
}

#[tauri::command]
async fn server_get(app: AppHandle) -> Option<String> {
    tabs(&app).server.as_ref().map(|s| s.origin().ascii_serialization())
}

#[tauri::command]
async fn server_set(app: AppHandle, url: String) -> Result<(), String> {
    let server = parse_server(&url)
        .ok_or("주소를 알아볼 수 없습니다. http:// 또는 https://로 시작하는 서버 주소를 넣으세요.")?;
    let (current, active) = {
        let t = tabs(&app);
        (t.server.clone(), t.active)
    };
    let r = if current.as_ref() == Some(&server) {
        match active {
            Some(id) => select(&app, id),
            None => open_tab(&app, server, None),
        }
    } else {
        reachable(&server)?;
        write_config(&app, SERVER_FILE, server.as_str()).map_err(|e| format!("주소를 저장하지 못했습니다: {e}"))?;
        use_server(&app, &server);
        let old: Vec<u32> = tabs(&app).list.drain(..).map(|t| t.id).collect();
        for id in old {
            if let Some(v) = app.get_webview(&label(id)) {
                let _ = v.close();
            }
        }
        open_tab(&app, server, None)
    };
    r.map_err(|e| e.to_string())
}

/// The server's pages may call tab_key and nothing else, and only from the server's own origin.
fn use_server(app: &AppHandle, server: &Url) {
    tabs(app).server = Some(server.clone());
    let origin = server.origin().ascii_serialization();
    let capability = CapabilityBuilder::new(format!("server {origin}"))
        .remote(format!("{origin}/*"))
        .local(false)
        .webviews(["tab-*"])
        .permission("allow-tab-key")
        .permission("allow-print-page")
        .permission("allow-badge")
        .permission("allow-os-notify");
    let _ = app.add_capability(capability);
}

/// The origin only (`http://host:port/`); without a scheme, http.
fn parse_server(text: &str) -> Option<Url> {
    let text = text.trim();
    let url = Url::parse(&if text.contains("://") { text.to_string() } else { format!("http://{text}") }).ok()?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return None;
    }
    Url::parse(&url.origin().ascii_serialization()).ok()
}

fn reachable(server: &Url) -> Result<(), String> {
    let fail = || format!("{}에 연결할 수 없습니다. 주소와 포트를 확인하세요.", server.origin().ascii_serialization());
    let addrs = server.socket_addrs(|| None).map_err(|_| fail())?;
    addrs.iter().any(|a| TcpStream::connect_timeout(a, Duration::from_secs(3)).is_ok()).then_some(()).ok_or_else(fail)
}

fn read_server(app: &AppHandle) -> Option<Url> {
    let mut places = Vec::new();
    if let Ok(dir) = app.path().app_config_dir() {
        places.push(dir.join(SERVER_FILE));
    }
    if let Some(dir) = std::env::current_exe().ok().as_deref().and_then(Path::parent) {
        places.push(dir.join(PRESET_FILE));
    }
    if let Ok(dir) = app.path().resource_dir() {
        places.push(dir.join(PRESET_FILE));
    }
    places.iter().find_map(|p| parse_server(&fs::read_to_string(p).ok()?))
}

fn write_config(app: &AppHandle, name: &str, text: &str) -> io::Result<()> {
    let dir = app.path().app_config_dir().map_err(io::Error::other)?;
    fs::create_dir_all(&dir)?;
    fs::write(dir.join(name), text)
}

fn read_tabs(app: &AppHandle, server: &Url) -> (usize, Vec<(Url, String)>) {
    let text =
        app.path().app_config_dir().ok().and_then(|d| fs::read_to_string(d.join(TABS_FILE)).ok()).unwrap_or_default();
    let mut lines = text.lines();
    let active = lines.next().and_then(|l| l.trim().parse().ok()).unwrap_or(0);
    let saved = lines
        .filter_map(|line| {
            let (url, title) = line.split_once('\t').unwrap_or((line, ""));
            let url = Url::parse(url).ok()?;
            (url.origin() == server.origin()).then(|| (url, title.to_string()))
        })
        .collect();
    (active, saved)
}

/// Where the window opens: where it was last left while its title bar still lies on a screen, or else 90% of the
/// main screen's free area, centred.
fn window_place(app: &AppHandle) -> Option<(LogicalPosition<f64>, LogicalSize<f64>, bool)> {
    let area = |m: &tauri::Monitor| {
        let (f, a) = (m.scale_factor(), m.work_area());
        (a.position.to_logical::<f64>(f), a.size.to_logical::<f64>(f))
    };
    let saved = app
        .path()
        .app_config_dir()
        .ok()
        .and_then(|d| fs::read_to_string(d.join(WINDOW_FILE)).ok())
        .map(|s| s.split_whitespace().filter_map(|x| x.parse::<f64>().ok()).collect::<Vec<_>>())
        .filter(|v| v.len() == 5);
    if let Some(v) = saved {
        let (at, size) = (LogicalPosition::new(v[0], v[1]), LogicalSize::new(v[2], v[3]));
        let seen = app.available_monitors().unwrap_or_default().iter().map(area).any(|(p, s)| {
            at.x + 120.0 < p.x + s.width && at.x + size.width - 120.0 > p.x && at.y >= p.y - 8.0 && at.y + 32.0 < p.y + s.height
        });
        if seen && size.width >= 720.0 && size.height >= 480.0 {
            return Some((at, size, v[4] != 0.0));
        }
    }
    let (p, s) = area(&app.primary_monitor().ok().flatten()?);
    let size = LogicalSize::new((s.width * 0.9).clamp(720.0_f64.min(s.width), s.width), (s.height * 0.9).clamp(480.0_f64.min(s.height), s.height));
    Some((LogicalPosition::new(p.x + (s.width - size.width) / 2.0, p.y + (s.height - size.height) / 2.0), size, false))
}

/// Keeps where the window was left, unless it is hidden in the Dock or full screen.
fn save_window(app: &AppHandle) {
    let Some(win) = app.get_window(WINDOW) else { return };
    if win.is_minimized().unwrap_or(true) || win.is_fullscreen().unwrap_or(true) {
        return;
    }
    let (Ok(f), Ok(at), Ok(size), Ok(max)) = (win.scale_factor(), win.outer_position(), win.inner_size(), win.is_maximized())
    else {
        return;
    };
    let (at, size) = (at.to_logical::<f64>(f), size.to_logical::<f64>(f));
    let _ = write_config(app, WINDOW_FILE, &format!("{} {} {} {} {}\n", at.x, at.y, size.width, size.height, u8::from(max)));
}

fn save_tabs(app: &AppHandle) {
    let (ids, server) = {
        let t = tabs(app);
        (t.list.iter().map(|t| t.id).collect::<Vec<_>>(), t.server.clone())
    };
    let Some(server) = server else { return };
    // Read before taking the lock: url() waits on the main thread.
    let live: Vec<(u32, Url)> = ids
        .into_iter()
        .filter_map(|id| Some((id, app.get_webview(&label(id))?.url().ok()?)))
        .filter(|(_, url)| url.origin() == server.origin() && url.path() != SIGN_IN)
        .collect();
    let text = {
        let mut t = tabs(app);
        for (id, url) in live {
            if let Some(tab) = t.list.iter_mut().find(|t| t.id == id) {
                tab.url = url;
            }
        }
        let at = t.list.iter().position(|x| Some(x.id) == t.active).unwrap_or(0);
        let mut text = format!("{at}\n");
        for x in &t.list {
            text.push_str(&format!("{}\t{}\n", x.url, x.title.replace(['\t', '\r', '\n'], " ")));
        }
        text
    };
    let _ = write_config(app, TABS_FILE, &text);
}

#[cfg(target_os = "macos")]
fn mac_menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<Wry>> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
    let server = MenuItemBuilder::with_id("server", "서버 주소 바꾸기…").build(app)?;
    let quit = MenuItemBuilder::with_id("quit", "요구사항 관리 종료").accelerator("Cmd+Q").build(app)?;
    let main = SubmenuBuilder::new(app, APP_NAME)
        .about(None)
        .separator()
        .item(&server)
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .item(&quit)
        .build()?;
    // Without an Edit menu, ⌘C and ⌘V do nothing in a macOS webview.
    let edit = SubmenuBuilder::new(app, "편집").undo().redo().separator().cut().copy().paste().select_all().build()?;
    MenuBuilder::new(app).items(&[&main, &edit]).build()
}
