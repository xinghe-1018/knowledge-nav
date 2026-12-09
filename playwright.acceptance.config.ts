import { defineConfig, devices } from '@playwright/test';
// 验收专用：复用已起的 4173 静态服务，系统 Edge headless
export default defineConfig({
  testDir: './tests/e2e',
  outputDir: 'test-results/acceptance',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 30000,
  reporter: [['list'], ['json', { outputFile: 'test-results/acceptance/results.json' }]],
  use: {
    baseURL: 'http://127.0.0.1:4173',
    channel: 'msedge',
    headless: true,
    trace: 'off',
    screenshot: 'off',
    video: 'off',
    ...devices['Desktop Chrome'],
  },
  projects: [{ name: 'edge', use: { ...devices['Desktop Chrome'] } }],
});
