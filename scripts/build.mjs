import { build } from "esbuild";
import { cp, mkdir, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
await rm(`${root}dist`, { recursive: true, force: true });
await build({
  absWorkingDir: root,
  entryPoints: ["node/server/index.ts", "node/server/migrate.ts"],
  outdir: "dist/server",
  outExtension: { ".js": ".mjs" },
  platform: "node",
  format: "esm",
  target: "node22",
  bundle: true,
  packages: "external",
  sourcemap: false,
});
await mkdir(`${root}dist/server/migrations`, { recursive: true });
await cp(`${root}node/server/migrations`, `${root}dist/server/migrations`, { recursive: true });
console.log("Built Daymark Node.js API and PostgreSQL migration runner in dist/server.");
