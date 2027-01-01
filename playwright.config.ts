import { defineConfig, devices } from '@playwright/test';
// On macOS, recording the trace's screencast makes WebKit's GPU memory grow with every test, to over 4 GB in a
// shard, until a page loses its WebGL context (#306). WebKit traces keep everything else.
const webkitTrace = { mode: 'retain-on-failure', screenshots: false } as const;
export default defineConfig({
  testDir: './tests/browser',
  timeout: 30000,
  fullyParallel: true,
  maxFailures: process.env.CI ? 5 : undefined,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : undefined,
  // CI's pull request report counts the tests from the JSON file.
  reporter: [
    ['list'],
    ['html', { open: 'never' }],
    ...(process.env.CI ? [['json', { outputFile: 'build/ci/playwright.json' }] as const] : []),
  ],
  use: {
    baseURL: 'http://127.0.0.1:6173',
    headless: process.env.LUDIC_HEADED !== '1',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: [
    {
      command: 'npm run test:browser:serve',
      url: 'http://127.0.0.1:6173/tests/browser/',
      reuseExistingServer: !process.env.CI,
    },
    {
      command: 'npm run docs:build && npm run docs:preview -- --host 127.0.0.1 --port 6174 --strictPort',
      url: 'http://127.0.0.1:6174/play/',
      reuseExistingServer: !process.env.CI,
    },
  ],
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: { args: ['--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'] },
      },
    },
    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'], launchOptions: { firefoxUserPrefs: { 'webgl.force-enabled': true } } },
    },
    { name: 'webkit', use: { ...devices['Desktop Safari'], trace: webkitTrace } },
    {
      name: 'mobile-chromium',
      use: {
        ...devices['Pixel 7'],
        defaultBrowserType: 'chromium',
        launchOptions: { args: ['--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'] },
      },
    },
    { name: 'mobile-webkit', use: { ...devices['iPhone 13'], trace: webkitTrace } },
  ],
});
