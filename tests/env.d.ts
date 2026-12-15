// Test-only view of the bindings (mirrors src/env.ts plus the migrations binding).
declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    MCP_EVENTS: string;
    OAUTH_KV: KVNamespace;
    TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
  }
}
