import { defineConfig, devices } from '@playwright/test'
const database = '/private/tmp/english-e2e-' + process.pid + '.sqlite'
export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 40_000,
  expect: { timeout: 10_000 },
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:5191',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 1000 } },
    },
  ],
  webServer: [
    {
      command: 'node --import tsx server/server.ts',
      env: {
        AI_MODE: 'mock',
        NODE_ENV: 'development',
        HOST: '127.0.0.1',
        PORT: '8891',
        ENGLISH_DATABASE: database,
      },
      url: 'http://127.0.0.1:8891/health',
      reuseExistingServer: false,
      timeout: 20_000,
    },
    {
      command: 'npm run dev:client -- --port 5191 --strictPort',
      env: { API_PROXY_TARGET: 'http://127.0.0.1:8891' },
      url: 'http://127.0.0.1:5191',
      reuseExistingServer: false,
      timeout: 20_000,
    },
  ],
})
