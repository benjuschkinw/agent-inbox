#!/usr/bin/env node
/**
 * Builds the static demo (`npm run demo`) into `demo-dist/`, which is gitignored.
 *
 * The pages are rendered by the real renderer in `src/`: this script only loads `src/demo.ts` and
 * writes out what it returns. It runs the TypeScript through Vite, which is already in the tree
 * (vitest depends on it), so the demo needs no build tool of its own.
 *
 * The result is a plain directory of files - English at `/`, German at `/de/` - that works from any
 * base path, so GitHub Pages can serve it under /<repo>/ (see .github/workflows/demo.yml).
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/**
 * `src/ui.ts` imports the OAuth provider library for its error types, and that library extends
 * `WorkerEntrypoint` from the `cloudflare:workers` built-in at module scope. Rendering HTML never
 * touches any of it, so the demo build resolves those built-ins to a stub rather than dragging a
 * Workers runtime into Node. Nothing in `src/` imports them directly.
 */
const cloudflareBuiltins = {
  name: "demo-cloudflare-builtins",
  resolveId: (id) => (id.startsWith("cloudflare:") ? `\0${id}` : null),
  load: (id) => (id.startsWith("\0cloudflare:") ? "export class WorkerEntrypoint {}\nexport class DurableObject {}\nexport class RpcTarget {}\nexport default {};\n" : null),
};

/** Loads src/demo.ts (and everything it imports) through Vite's SSR transform. */
async function loadDemoModule() {
  const { createServer } = await import("vite");
  const server = await createServer({
    root: ROOT,
    configFile: false, // vitest.config.ts is for the Workers test runner, not for this
    logLevel: "warn",
    appType: "custom",
    plugins: [cloudflareBuiltins],
    // Without this the library stays external and Node would import `cloudflare:workers` itself,
    // where the stub above cannot reach it.
    ssr: { noExternal: ["@cloudflare/workers-oauth-provider"] },
    server: { middlewareMode: true, watch: null },
  });
  try {
    return await server.ssrLoadModule("/src/demo.ts");
  } finally {
    await server.close();
  }
}

/** Writes the demo into `outDir` (emptied first) and returns the relative paths written. */
export async function buildDemo({ outDir = path.join(ROOT, "demo-dist"), now = Date.now() } = {}) {
  const { buildDemoFiles } = await loadDemoModule();
  const files = buildDemoFiles(now);
  await rm(outDir, { recursive: true, force: true });
  for (const file of files) {
    const target = path.join(outDir, file.path);
    if (!path.resolve(target).startsWith(path.resolve(outDir) + path.sep)) throw new Error(`demo file escapes the output directory: ${file.path}`);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, "bytes" in file ? file.bytes : file.text);
  }
  return files.map((file) => file.path);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const outDir = process.argv[2] ? path.resolve(process.argv[2]) : path.join(ROOT, "demo-dist");
  const written = await buildDemo({ outDir });
  console.log(`demo: ${written.length} files in ${path.relative(process.cwd(), outDir) || "."}`);
  for (const file of written) console.log(`  ${file}`);
}
