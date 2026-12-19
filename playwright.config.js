import { defineConfig } from "@playwright/test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const externalBaseUrl = process.env.PLAYWRIGHT_EXTERNAL_BASE_URL;
const port = Number(process.env.E2E_PORT || 3301);
const baseURL = externalBaseUrl || `http://127.0.0.1:${port}`;
let isolatedRuntime = null;

if (!externalBaseUrl) {
  isolatedRuntime = mkdtempSync(join(tmpdir(), "castline-e2e-"));
  const emptyEnvPath = join(isolatedRuntime, ".env");
  const emptySecretsPath = join(isolatedRuntime, "secrets.json");
  writeFileSync(emptyEnvPath, "");
  writeFileSync(emptySecretsPath, "{}");
  process.env.PLAYWRIGHT_RUNTIME_DIR = isolatedRuntime;
}
process.env.PLAYWRIGHT_BASE_URL = baseURL;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: "list",
  use: {
    baseURL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    viewport: { width: 1280, height: 800 },
  },
  globalSetup: "./e2e/global-setup.js",
  globalTeardown: "./e2e/global-teardown.js",
  webServer: isolatedRuntime ? {
    command: "node src/server.js",
    url: `${baseURL}/health`,
    timeout: 120_000,
    reuseExistingServer: false,
    env: {
      ...process.env,
      NODE_ENV: "test",
      HOST: "127.0.0.1",
      PORT: String(port),
      DB_DRIVER: "sqlite",
      DB_PATH: join(isolatedRuntime, "scheduler.db"),
      STORAGE_ROOT: join(isolatedRuntime, "storage"),
      DOTENV_CONFIG_PATH: join(isolatedRuntime, ".env"),
      SECRETS_FILE: join(isolatedRuntime, "secrets.json"),
      REQUIRE_AUTH: "true",
      AUTH_COOKIE_NAME: "scheduler_auth",
      AUTH_COOKIE_SECURE: "false",
      JWT_SECRET: "castline-e2e-only-signing-key",
      LOGIN_EMAIL: "e2e-admin@scheduler.local",
      LOGIN_PASSWORD: "e2e-only-admin-password",
      DRY_RUN: "true",
      DATABASE_URL: "",
      GOOGLE_CLIENT_ID: "",
      GOOGLE_CLIENT_SECRET: "",
      GOOGLE_SSO_CLIENT_ID: "",
      GOOGLE_SSO_CLIENT_SECRET: "",
      INSTAGRAM_APP_ID: "",
      INSTAGRAM_APP_SECRET: "",
      FACEBOOK_APP_ID: "",
      FACEBOOK_APP_SECRET: "",
      TOKEN_ENCRYPTION_KEY: "",
      MEDIA_SIGNING_SECRET: "",
      APP_PUBLIC_URL: "",
    },
  } : undefined,
  projects: [
    {
      name: "chromium-auth",
      use: {
        browserName: "chromium",
        storageState: "e2e/storageState.json",
      },
    },
  ],
});
