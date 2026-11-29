# req 데스크톱

창 하나에 탭 여러 개로 req 서버 화면을 여는 얇은 앱(Tauri 2). 화면과 업무 로직은 모두 서버에 있고, 화면 수정은 서버 배포로 나간다. 앱은 탭, 서버 주소, 내려받기만 맡는다.

## 구조

- 창 하나(처음 1440×900). 맨 위 40px는 탭 줄(`ui/strip.html`, 앱 안의 작은 페이지), 그 아래는 탭마다 웹뷰 하나가 서버 주소를 연다 (`Window::add_child`, tauri `unstable` 기능).
- 탭 줄이 곧 제목줄이다 (Notion처럼). macOS는 창 단추가 탭 줄 왼쪽에 들어가고, Windows는 시스템 테두리 없이 탭 줄 오른쪽 끝에 최소화·최대화·닫기 단추를 그린다. 빈 곳을 끌면 창이 움직이고, 두 번 누르면 최대화된다.
- 탭을 바꾸면 그 탭의 웹뷰만 보이고 나머지는 숨는다. 숨은 탭도 페이지와 상태를 그대로 갖고 있다. 창 크기를 바꾸면 모든 웹뷰를 다시 맞춘다.
- 모든 웹뷰는 같은 저장소(macOS WKWebsiteDataStore 기본, Windows WebView2 같은 사용자 데이터 폴더)를 쓴다. 한 탭에서 로그인하면 다른 탭도 로그인된 상태다.
- 서버 화면에서 앱으로 닿는 길은 `tab_key` 명령 하나뿐이다. 서버 주소(origin)에만, `tab-*` 웹뷰에만, 실행 중에 허용한다 (`use_server`). 탭 줄과 서버 주소 화면은 `capabilities/`의 로컬 권한을 쓴다.

## 쓰는 법

| 키 (macOS는 ⌘도 된다) | 하는 일 |
| --- | --- |
| Ctrl+T | 새 탭 (홈 `/`) |
| Ctrl+W | 지금 탭 닫기 (마지막 탭이면 새 홈 탭이 남는다) |
| Ctrl+Tab / Ctrl+Shift+Tab | 다음 / 이전 탭 |
| Ctrl+1 … Ctrl+8, Ctrl+9 | 그 번째 탭, 마지막 탭 |
| Ctrl+R | 지금 탭 새로 고침 |

- 서버 링크를 Ctrl+클릭(macOS ⌘+클릭)·가운데 클릭하거나 `target=_blank`·`window.open`으로 열면 새 탭이 바로 옆에 열린다. 다른 주소는 기본 브라우저로 연다.
- 탭 이름은 그 페이지의 `document.title`이다. 탭 가운데 클릭으로도 닫는다.
- 서버가 보내는 파일(엑셀 내보내기 등)은 내려받기 폴더에 저장하고 탭 줄 오른쪽에 알린다 (‘폴더 열기’).
- 껐다 켜면 마지막에 열려 있던 탭들(주소와 이름)이 돌아온다. 처음에는 고르던 탭만 불러오고, 나머지는 누를 때 불러온다.
  로그인은 앱을 끄면 끝난다(세션 쿠키). 다시 켜면 로그인 화면이 나오고, 로그인 화면으로 넘어간 탭은 원래 주소를 기억해 둔다.

## 아직 안 되는 것

- 탭을 닫을 때 저장하지 않은 내용이 있어도 묻지 않는다 (`beforeunload`를 거치지 않고 웹뷰를 닫는다).
- 탭 끌어서 순서 바꾸기, 닫은 탭 다시 열기, 창 여러 개는 없다.
- Windows에서는 아직 돌려 보지 않았다 (Ctrl+W·Ctrl+T가 WebView2에서 페이지까지 오는지 확인할 것).

## 개발용 자체 시험 (macOS 디버그 빌드)

`REQ_SELFTEST=<단계 파일>`로 켜면 단계대로 화면을 몬다: 탭에서 JS 실행, 대기, 창 크기, 창 닫기, 스크린숏 요청. 형식은 `src-tauri/src/selftest.rs` 맨 위. 화면이 잠겨 있거나 창이 가려져도 웹뷰가 그리기를 멈추지 않게 한다. 릴리스 빌드에는 들어가지 않는다.

## 서버 주소

- 처음 켜면 서버 주소를 묻는다 (`ui/setup.html`). 연결되는지 확인한 뒤 앱 설정 폴더의 `server.txt`에 기억한다.
  - Windows `%APPDATA%\local.req.desktop\`, macOS `~/Library/Application Support/local.req.desktop/`
  - 열린 탭은 같은 폴더의 `tabs.txt`.
- 회사 배포: 실행 파일 옆(`req.exe`와 같은 폴더)에 `req-server.txt`(주소 한 줄)를 두면 묻지 않는다. 사용자가 한 번 바꾸면 그 값(`server.txt`)이 먼저다. 설치파일에 넣으려면 `build-windows.ps1 -Server <주소>`.
- 나중에 바꾸기: 탭 줄 오른쪽 끝 톱니바퀴 (macOS는 메뉴 req › 서버 주소 바꾸기…). 주소가 바뀌면 열린 탭은 닫히고 새 서버의 홈이 열린다.

## 빌드

판은 모두 고정한다: `tauri =2.12.5`(`unstable`), `tauri-build =2.7.4`, `tauri-plugin-opener =2.7.2`, npm `@tauri-apps/cli 2.12.4`. 공개 14일이 지난 판만 쓴다.

```sh
python3 desktop/scripts/crate_age.py      # Cargo.lock의 crate가 모두 14일이 지났는지 (Windows·macOS 빌드에 들어가는 것)
cd desktop && npm ci
npx tauri build --target aarch64-apple-darwin --bundles app   # macOS .app (src-tauri/target/.../bundle/macos/req.app)
```

### Windows 설치파일

Windows PC에서 만든다 (macOS에서 교차 빌드하지 않는다). 결과는 사용자별(currentUser) NSIS 설치파일, 한국어, WebView2 미포함(Windows 10/11의 Edge에 있다). 관리자 권한 없이 `%LOCALAPPDATA%\req`에 설치된다.

필요한 것:

- Rust 1.96.0, 대상 `x86_64-pc-windows-msvc` (스크립트가 `rustup toolchain install`로 맞춘다)
- Visual Studio Build Tools의 C++ 빌드 도구 (MSVC 링커)
- Node.js 22 LTS와 npm
- 처음 빌드할 때 tauri가 NSIS 도구를 내려받는다. 인터넷이 없는 PC라면 인터넷이 되는 PC의 `%LOCALAPPDATA%\tauri\NSIS`를 같은 곳에 옮겨 둔다.

```powershell
powershell -ExecutionPolicy Bypass -File desktop\scripts\build-windows.ps1 -Out C:\req-out
# 서버 주소를 넣은 회사 배포판
powershell -ExecutionPolicy Bypass -File desktop\scripts\build-windows.ps1 -Server https://서버이름:8080 -Out C:\req-out
```

설치파일은 `C:\req-out\req_0.1.0_x64-setup.exe`. 조용히 설치는 `/S`. 서명하지 않았으므로 SmartScreen 경고가 뜰 수 있다.

GitHub Actions로 만든다: `gh workflow run desktop-windows.yml [-f server=<서버 주소>]`. 설치파일은 실행의 artifact(req-desktop-windows)로 받는다 (`.github/workflows/desktop-windows.yml`).
