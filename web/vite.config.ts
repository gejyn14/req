import react from '@vitejs/plugin-react'
import { configDefaults, defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react()],
  build: { target: ['edge120'] },
  server: {
    // the export-columns fixture lives with the server tests (src/grid/columns.fixture.test.ts reads it); nothing else outside web/
    fs: { allow: ['.', '../server/src/test/resources/export'] },
    proxy: {
      '/api': 'http://localhost:8080',
      '/ws': { target: 'http://localhost:8080', ws: true },
    },
  },
  test: { environment: 'jsdom', exclude: [...configDefaults.exclude, 'e2e/**'] },
})
