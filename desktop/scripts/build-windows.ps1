# req 데스크톱 앱의 Windows 설치파일(x64, NSIS, 사용자별 설치, 한국어)을 만든다. Windows PC에서 돌린다.
#
#   powershell -ExecutionPolicy Bypass -File desktop\scripts\build-windows.ps1 [-Server <주소>] [-Out <폴더>]
#
# -Server를 주면 그 서버 주소가 설치파일에 들어간다 (req-server.txt, 실행 파일 옆). 처음 켤 때 묻지 않는다.
# 필요한 것: Rust 1.96.0 (x86_64-pc-windows-msvc), Visual Studio Build Tools(C++), Node.js와 npm.
# WebView2는 넣지 않는다: Windows 10/11의 Edge에 이미 있다.
# 처음 빌드할 때 tauri가 NSIS 도구를 내려받는다. 인터넷이 없는 PC라면 %LOCALAPPDATA%\tauri\NSIS를 미리 옮겨 둔다.
param(
    [string]$Server = "",
    [string]$Out = ""
)

$ErrorActionPreference = "Stop"
$desktop = Split-Path -Parent $PSScriptRoot
$tauriDir = Join-Path $desktop "src-tauri"
$target = "x86_64-pc-windows-msvc"
if (-not $Out) { $Out = Join-Path $desktop "out" }

function Run([string]$exe, [string[]]$arguments) {
    & $exe @arguments
    if ($LASTEXITCODE -ne 0) { throw "$exe $($arguments -join ' ') 실패 (종료 코드 $LASTEXITCODE)" }
}

Write-Host "Rust 1.96.0 ($target)"
Run "rustup" @("toolchain", "install", "1.96.0", "--profile", "minimal", "--target", $target)
$env:RUSTUP_TOOLCHAIN = "1.96.0"
Run "rustc" @("--version")
Run "node" @("--version")

Push-Location $desktop
try {
    Run "npm.cmd" @("ci", "--no-audit", "--no-fund")

    $buildArgs = @("build", "--target", $target, "--bundles", "nsis")
    $preset = Join-Path $tauriDir "preset"
    if (Test-Path $preset) { Remove-Item -Recurse -Force $preset }
    if ($Server) {
        New-Item -ItemType Directory -Force -Path $preset | Out-Null
        $utf8 = New-Object System.Text.UTF8Encoding $false
        [System.IO.File]::WriteAllText((Join-Path $preset "req-server.txt"), $Server.Trim(), $utf8)
        [System.IO.File]::WriteAllText((Join-Path $preset "tauri.preset.json"),
            '{"bundle":{"resources":{"preset/req-server.txt":"req-server.txt"}}}', $utf8)
        $buildArgs += @("--config", (Join-Path $preset "tauri.preset.json"))
        Write-Host "서버 주소를 설치파일에 넣습니다: $Server"
    }
    # --locked: Cargo.lock 그대로 (scripts/crate_age.py가 14일 규칙을 확인한 판)
    $buildArgs += @("--", "--locked")
    Run (Join-Path $desktop "node_modules\.bin\tauri.cmd") $buildArgs
} finally {
    Pop-Location
}

$bundle = Join-Path $tauriDir "target\$target\release\bundle\nsis"
$setup = Get-ChildItem $bundle -Filter "*-setup.exe" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $setup) { throw "설치파일이 없습니다: $bundle" }
New-Item -ItemType Directory -Force -Path $Out | Out-Null
Copy-Item $setup.FullName $Out -Force
$size = [math]::Round($setup.Length / 1MB, 1)
Write-Host "설치파일: $(Join-Path $Out $setup.Name) ($size MB)"
