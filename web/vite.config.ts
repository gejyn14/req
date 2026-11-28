import react from '@vitejs/plugin-react'
import { configDefaults, defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react()],
  build: { target: ['edge120'] },
  server: {
    // fixtures shared with the server tests (src/grid/columns.fixture.test.ts, src/richtext/value.fixture.test.ts, src/doc/yjsFixtures.test.ts)
    // and the 현행 분석 sample (src/analysis/read.test.ts); nothing else outside web/
    fs: { allow: ['.', '../server/src/test/resources/export', '../server/src/test/resources/richtext', '../server/src/test/resources/doc', '../docs/import'] },
    proxy: {
      '/api': 'http://localhost:8080',
      '/ws': { target: 'http://localhost:8080', ws: true },
    },
  },
  test: { environment: 'jsdom', setupFiles: ['./src/testSetup.ts'], exclude: [...configDefaults.exclude, 'e2e/**'] },
})
