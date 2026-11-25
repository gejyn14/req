# Development

## Prerequisites

- JDK 17+ to start Gradle. The build downloads Java 25 itself through the Gradle toolchain (foojay resolver), so the first build needs internet.
- Node 25 and npm.
- A container runtime for Testcontainers (Docker or podman). No local PostgreSQL install is needed.

## Podman (Testcontainers)

Testcontainers talks to the podman socket. Set these in every shell that runs server tests or `bootTestRun`:

```bash
export DOCKER_HOST="unix://$(podman machine inspect --format '{{.ConnectionInfo.PodmanSocket.Path}}')"
export TESTCONTAINERS_RYUK_DISABLED=true
```

Tests and the dev server use the image `postgres:16`. Its default locale is a UTF-8 locale in which Hangul counts as letters; the server refuses to start on a database where it does not (`StartupChecks`).

## Commands

| What | Command |
| --- | --- |
| Server tests | `./gradlew :server:test` |
| Web unit tests (Vitest) | `cd web && npm test` |
| E2E tests (Playwright) | `cd web && npm run build && npx playwright test` |
| Run server for development (port 8080) | `./gradlew :server:bootTestRun --args=--spring.profiles.active=dev` |
| Run server for E2E (port 18080) | `./gradlew :server:bootTestRun --args=--spring.profiles.active=e2e` |
| Vite dev server (proxies `/api` and `/ws` to 8080) | `cd web && npm run dev` |
| Build the jar (includes the web app) | `./gradlew :server:bootJar` |
| Build the offline bundles (Linux tar.gz, Windows zip) | `./gradlew bundle` |
| Smoke-test the Linux bundle (podman) | `scripts/smoke-linux-bundle.sh` |

`bootTestRun` starts `TestReqApplication` from the server test sources, which runs the application on a throwaway Testcontainers PostgreSQL. The `dev` and `e2e` profiles serve `file:../web/dist/`, so run `npm run build` in `web/` after changing the UI.

## Offline bundles

`./gradlew bundle` writes `build/dist/req-<version>-linux-x64.tar.gz` and `req-<version>-windows-x64.zip`. Each holds the server jar, a Temurin 25 JRE, the start and backup scripts, `config/` and the install guide. The sources are in `dist/`, and the install guide is `dist/docs/INSTALL.md` (Korean).

- The JREs come from the URLs in `gradle.properties`. They are downloaded once into `~/.gradle/req-jre/` and must match the sha256 there, or the build fails.
- `checkNoExternalUrls` runs first. It fails when `web/dist` names an http(s) URL outside its allowlist in `build.gradle.kts`.
- `checkBundleSize` runs last. It fails when any file in `build/dist` is 150MB or more, the airgap's limit.
- `.cmd` files are CRLF and ASCII only, because cmd.exe reads them in the console code page. `.sh` files are LF. `.gitattributes` keeps both that way.

`scripts/smoke-linux-bundle.sh` tests the Linux bundle on podman:
- It checks that `config/application.yml` is mode 600 in the tarball: it will hold the DB password.
- It starts the bundle in `debian:bookworm-slim` (linux/amd64, emulated on an arm64 Mac) beside `postgres:16`, in a pod with no network, and checks `/actuator/health`.
- It checks the TLS-proxy headers and an upload. The proxy is 127.0.0.1, the shipped `internal-proxies`; `[::1]` plays another LAN machine whose `X-Forwarded-*`, and a forged `X-Forwarded-For`, must not reach the audit log.
- It runs `bin/backup.sh` and checks its output, then runs it with `REQ_STORAGE_DIR` at a wrong folder, which must fail and leave the backups as they were, and last with `data/files` moved behind a symlink, which must back up the folder the symlink names.
- Last, it drills INSTALL §8: it restores the newest dump with `pg_restore --exit-on-error --single-transaction` into a fresh database owned and restored by a role that is no superuser, unpacks the files archive into an empty folder, starts the bundle on the two, logs in, reads the 화면 list and downloads the file uploaded before the backup, which must have the same bytes.
- Checks after the health probe do not stop the run; it fails at the end listing every one that did not hold.
- It needs a JDK 17+ `javac` for its three small probes, because the bundled JRE has no compiler.

The Windows bundle is checked by hand on a Windows PC:
1. Unzip it.
2. Set the DB and admin passwords in `config\application.yml`.
3. Run `bin\req.cmd`.
4. Log in at `http://localhost:8080/`.

Run `bin\backup.cmd` once too, then once with `REQ_STORAGE_DIR` set to a missing folder: it must print `Backup stopped:` and leave `BACKUP_DIR` as it was.

## Build id

Gradle computes the build id (`-PbuildId=...`, otherwise `<version>-<epochMillis>`). It goes into `build-info.properties` as `build.id` for the server and into `VITE_BUILD_ID` for the web build. Both sides fall back to `dev`.

## Ports

- 8080: dev server
- 18080: E2E server
