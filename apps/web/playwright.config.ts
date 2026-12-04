import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  workers: 3,
  use: { baseURL: 'http://127.0.0.1:4181', browserName: 'chromium', screenshot: 'only-on-failure' },
  webServer: {
    command: 'pnpm run build && pnpm exec vite preview --port 4181 --strictPort --host 127.0.0.1',
    url: 'http://127.0.0.1:4181',
    reuseExistingServer: false,
  },
})
