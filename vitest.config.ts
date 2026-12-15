import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => {
      const migrations = await readD1Migrations(path.join(path.dirname(fileURLToPath(import.meta.url)), "migrations"));
      return {
        // Your own wrangler.jsonc if you ran `npm run setup`, otherwise the committed template (placeholder ids).
        wrangler: { configPath: existsSync("./wrangler.jsonc") ? "./wrangler.jsonc" : "./wrangler.example.jsonc" },
        // The AI binding is remote-only; tests must never reach Workers AI (cost, credentials).
        // Tests inject a mocked `AI` through the env instead.
        remoteBindings: false,
        miniflare: {
          // Synthetic test configuration only. No real values anywhere in this repo.
          bindings: {
            TEST_MIGRATIONS: migrations,
            MCP_EVENTS: "openai",
            PUBLIC_ORIGIN: "https://postfach.test",
            ACCESS_TEAM_DOMAIN: "test-team.cloudflareaccess.com",
            ACCESS_AUD: "test-audience-tag",
            ACCESS_ALLOWED_EMAILS: "owner@example.com, Second@Example.com",
            // The suite asserts the German UI copy; tests/i18n.test.ts overrides this per call.
            UI_LANG: "de",
          },
        },
      };
    }),
  ],
  test: {
    // Worker tests only. scripts/*.test.mjs are Node tests (node --test); agent worktrees under .claude/ are not ours.
    include: ["tests/**/*.test.ts"],
    setupFiles: ["./tests/setup.ts"],
  },
});
