import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  // @perf (perf.spec.ts) needs a server seeded with 20,000 screens: only `PERF=1 npx playwright test --grep @perf` runs it.
  grepInvert: process.env.PERF ? undefined : /@perf/,
  use: { baseURL: 'http://127.0.0.1:18080', trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  webServer: {
    command: 'cd .. && ./gradlew :server:bootTestRun --args=--spring.profiles.active=e2e',
    url: 'http://127.0.0.1:18080/actuator/health',
    reuseExistingServer: true,
    timeout: 180000,
  },
})
