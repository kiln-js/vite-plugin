// Loads kiln.config.ts from the project root. Kiln's settings live there, not in vite.config.
// The file is bundled with esbuild and required synchronously, so kiln() can read its options
// when the Vite config is evaluated.

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { buildSync } from "esbuild";
import type { KilnConfig } from "@kiln-js/core";

const CANDIDATES = ["kiln.config.ts", "kiln.config.tsx", "kiln.config.mjs", "kiln.config.js"];

export function findKilnConfig(root: string): string | null {
  for (const name of CANDIDATES) {
    const file = path.join(root, name);
    if (fs.existsSync(file)) return file;
  }
  return null;
}

export function loadKilnConfig(root: string = process.cwd()): KilnConfig {
  const file = findKilnConfig(root);
  if (!file) return {};

  const outdir = path.join(root, ".kiln");
  fs.mkdirSync(outdir, { recursive: true });
  const outfile = path.join(outdir, "kiln.config.cjs");
  buildSync({
    entryPoints: [file],
    outfile,
    bundle: true,
    platform: "node",
    format: "cjs",
    // React is never needed by a config file, but keep it external in case a helper imports it.
    external: ["react", "react-dom"],
    logLevel: "silent",
    write: true,
  });

  const require = createRequire(path.join(root, "package.json"));
  delete (require as unknown as { cache: Record<string, unknown> }).cache[outfile];
  const mod = require(outfile) as { default?: KilnConfig } & KilnConfig;
  return mod.default ?? mod;
}
