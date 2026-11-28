"""Checks that every crate the app builds with was published at least 14 days ago (the npm minimumReleaseAge rule).

python3 desktop/scripts/crate_age.py [--days 14] [--all]

Looks at the crates of src-tauri/Cargo.lock that the Windows and macOS builds use (cargo metadata --filter-platform);
--all checks every crate in the lock file. Publication times come from the crates.io sparse index (pubtime).
Prints each crate that is too new with the newest compatible version old enough, and exits 1 if there is one.
"""
import json
import subprocess
import sys
import tomllib
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

LOCK = Path(__file__).resolve().parents[1] / "src-tauri" / "Cargo.lock"
TARGETS = ["x86_64-pc-windows-msvc", "aarch64-apple-darwin", "x86_64-apple-darwin"]


def index_path(name: str) -> str:
    n = name.lower()
    if len(n) <= 2:
        return f"{len(n)}/{n}"
    if len(n) == 3:
        return f"3/{n[0]}/{n}"
    return f"{n[:2]}/{n[2:4]}/{n}"


def releases(name: str) -> list[dict]:
    req = urllib.request.Request(f"https://index.crates.io/{index_path(name)}", headers={"User-Agent": "crate-age-check"})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                return [json.loads(line) for line in r.read().decode().splitlines() if line.strip()]
        except OSError:
            if attempt == 3:
                raise
    return []


def compatible(version: str) -> tuple:
    """The semver range cargo may pick from: 1.x.y by major, 0.x.y by minor, 0.0.z exactly."""
    major, minor, patch = (version.split("+")[0].split("-")[0].split(".") + ["0", "0"])[:3]
    return (major,) if major != "0" else (major, minor) if minor != "0" else (major, minor, patch)


def used() -> set[tuple[str, str]]:
    found = set()
    for target in TARGETS:
        meta = json.loads(subprocess.run(
            ["cargo", "metadata", "-q", "--format-version", "1", "--filter-platform", target],
            cwd=LOCK.parent, capture_output=True, text=True, check=True).stdout)
        ids = {n["id"] for n in meta["resolve"]["nodes"]}
        found |= {(p["name"], p["version"]) for p in meta["packages"] if p["id"] in ids}
    return found


def main() -> int:
    days = int(sys.argv[sys.argv.index("--days") + 1]) if "--days" in sys.argv else 14
    cutoff = (datetime.now(timezone.utc) - timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%SZ")
    pkgs = [p for p in tomllib.loads(LOCK.read_text())["package"] if p.get("source", "").startswith("registry+")]
    if "--all" not in sys.argv:
        keep = used()
        pkgs = [p for p in pkgs if (p["name"], p["version"]) in keep]
    names = sorted({p["name"] for p in pkgs})
    with ThreadPoolExecutor(8) as pool:
        index = dict(zip(names, pool.map(releases, names)))
    newest = ""
    too_new = 0
    for p in sorted(pkgs, key=lambda p: p["name"]):
        rows = index[p["name"]]
        when = next((r.get("pubtime", "") for r in rows if r["vers"] == p["version"]), "")
        if not when:
            print(f"NO DATE {p['name']} {p['version']}")
            too_new += 1
            continue
        newest = max(newest, when)
        if when > cutoff:
            ok = [r["vers"] for r in rows if r.get("pubtime", "") <= cutoff and not r["yanked"]
                  and "-" not in r["vers"] and compatible(r["vers"]) == compatible(p["version"])]
            print(f"TOO NEW {p['name']} {p['version']} ({when[:10]}) -> {ok[-1] if ok else 'none'}")
            too_new += 1
    print(f"{len(pkgs)} crates, {too_new} younger than {days} days (cutoff {cutoff[:10]}, newest {newest[:10]})")
    return 1 if too_new else 0


if __name__ == "__main__":
    sys.exit(main())
