// SPDX-License-Identifier: GPL-3.0-or-later
import { defineConfig, devices } from '@playwright/test';

/** The editor's dev server, over games/e2e-editor (made by e2e/setup.ts as it starts), and the game's, which its Play buttons open. */
export const EDITOR_PORT = 5292;
export const GAME_PORT = 5293;

export default defineConfig({
  testDir: 'e2e',
  timeout: 180_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  // (whatever happens to the run, the game it made goes)
  globalTeardown: './e2e/setup.ts',
  use: { baseURL: `http://localhost:${EDITOR_PORT}` },
  projects: [{
    name: 'chromium',
    use: {
      ...devices['Desktop Chrome'],
      viewport: { width: 1600, height: 1000 },
      headless: true,
      // (as the game's own e2e: WebGL on SwiftShader, and audio to Chromium's fake output; the game's page is muted too, by &mute)
      launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required', '--disable-audio-output'] },
    },
  }],
  // (in order, and never reused: the editor's command makes the game the game's server then offers)
  webServer: [
    {
      command: `npx tsx e2e/setup.ts && AU_EDITOR_GAME=e2e-editor VITE_EDITOR_PLAY_URL=http://localhost:${GAME_PORT} npx vite --port ${EDITOR_PORT} --strictPort`,
      url: `http://localhost:${EDITOR_PORT}`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: `npm run dev -- --port ${GAME_PORT} --strictPort`,
      cwd: '../web',
      url: `http://localhost:${GAME_PORT}`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
