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

`bootTestRun` starts `TestReqApplication` from the server test sources, which runs the application on a throwaway Testcontainers PostgreSQL. The `dev` and `e2e` profiles serve `file:../web/dist/`, so run `npm run build` in `web/` after changing the UI.

## Build id

Gradle computes the build id (`-PbuildId=...`, otherwise `<version>-<epochMillis>`). It goes into `build-info.properties` as `build.id` for the server and into `VITE_BUILD_ID` for the web build. Both sides fall back to `dev`.

## Ports

- 8080: dev server
- 18080: E2E server
