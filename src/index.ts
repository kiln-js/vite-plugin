import fs from "node:fs";
import path from "node:path";
import react from "@vitejs/plugin-react";
import type { Plugin, PluginOption } from "vite";
import { scanRoutes, scanApi, scanSpecials, type SpecialRecord } from "@kiln-js/core/scan";
import { enabledAddons, type KilnConfig } from "@kiln-js/core";

import { createScanCache, type ScanCache } from "./cache";
import { loadKilnConfig } from "./config";
export { buildCacheStats } from "./cache";
export type { CacheStats } from "./cache";
export { findKilnConfig } from "./config";
export { loadKilnConfig } from "./config";

const VIRTUAL = "virtual:kiln-routes";
const VIRTUAL_ISLANDS = "virtual:kiln-islands";
const RESOLVED = "\0" + VIRTUAL;
const RESOLVED_ISLANDS = "\0" + VIRTUAL_ISLANDS;
const SERVER_FILE = /\.server(\.[jt]sx?)?$/;
const ENTRY_FILE = /[\\/](app|\.kiln)[\\/](client|server)\.(tsx|ts|jsx|js)$/;
const ISLAND_DIRECTIVE = /^\s*(?:\/\/[^\n]*\n\s*)*(["'])use island\1/;
const SERVER_EXPORTS = new Set(["loader", "action", "revalidate"]);

const PRELUDE = `import __kilnRoutes, { api as __kilnApi, specials as __kilnSpecials } from "${VIRTUAL}";
import __kilnIslands from "${VIRTUAL_ISLANDS}";
globalThis.__KILN_ROUTES__ = __kilnRoutes;
globalThis.__KILN_API__ = __kilnApi;
globalThis.__KILN_SPECIALS__ = __kilnSpecials;
globalThis.__KILN_ISLANDS__ = __kilnIslands;
`;

const TITLE_IMPORT = `import { Title as KilnTitle } from "@kiln-js/core";\n`;
const norm = (p: string) => p.replace(/\\/g, "/");

export interface KilnPluginSpec {
  name: string;
  vite?: () => PluginOption[];
}

export interface KilnOptions {
  root?: string;
  pagesDir?: string;
  apiDir?: string;
  appDir?: string;
  plugins?: KilnPluginSpec[];
  /** Skip reading kiln.config.ts. Tests use this. */
  skipConfig?: boolean;
}

// Rewrites <kiln:title> in JSX only. Strings, template literals, and comments are untouched.
export function rewriteTitleTags(code: string): string {
  const n = code.length;
  let out = "";
  let i = 0;

  const isStart = (k: number) => {
    const c = code[k];
    if (c === '"' || c === "'" || c === "`") return true;
    return c === "/" && (code[k + 1] === "/" || code[k + 1] === "*");
  };

  while (i < n) {
    let j = i;
    while (j < n && !isStart(j)) j++;
    out += code.slice(i, j).replace(/<(\/?)kiln:title\b/g, "<$1KilnTitle");
    i = j;
    if (i >= n) break;

    const c = code[i];
    let end: number;
    if (c === "/" && code[i + 1] === "/") {
      end = code.indexOf("\n", i);
      if (end === -1) end = n;
    } else if (c === "/" && code[i + 1] === "*") {
      end = code.indexOf("*/", i + 2);
      end = end === -1 ? n : end + 2;
    } else if (c === "`") {
      end = i + 1;
      while (end < n && code[end] !== "`") end += code[end] === "\\" ? 2 : 1;
      end = Math.min(end + 1, n);
    } else {
      end = i + 1;
      while (end < n && code[end] !== c && code[end] !== "\n") end += code[end] === "\\" ? 2 : 1;
      if (end < n && code[end] === c) end += 1;
    }
    out += code.slice(i, end);
    i = end;
  }
  return out;
}

// ---- Compiling server-only code out of the browser bundle ------------------

interface Edit {
  start: number;
  end: number;
  text: string;
}

function declaredNames(decl: any): string[] {
  if (decl.type === "FunctionDeclaration") return decl.id ? [decl.id.name] : [];
  if (decl.type === "VariableDeclaration") {
    return decl.declarations.flatMap((d: any) => (d.id.type === "Identifier" ? [d.id.name] : []));
  }
  return [];
}

function collectIdentifiers(nodes: unknown[]): Set<string> {
  const names = new Set<string>();
  const visit = (node: any) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (node.type === "Identifier") names.add(node.name);
    for (const key of Object.keys(node)) {
      if (key === "type" || key === "start" || key === "end" || key === "loc") continue;
      visit(node[key]);
    }
  };
  nodes.forEach(visit);
  return names;
}

function applyEdits(code: string, edits: Edit[]): string {
  let out = code;
  for (const e of [...edits].sort((a, b) => b.start - a.start)) {
    out = out.slice(0, e.start) + e.text + out.slice(e.end);
  }
  return out;
}

// null keeps the import, "" removes it, anything else replaces it.
function rebuildImport(node: any, used: Set<string>): string | null {
  const specifiers: any[] = node.specifiers;
  if (specifiers.length === 0) return null;
  const keep = specifiers.filter((s) => used.has(s.local.name));
  if (keep.length === specifiers.length) return null;
  if (keep.length === 0) return "";

  const parts: string[] = [];
  const def = keep.find((s) => s.type === "ImportDefaultSpecifier");
  const ns = keep.find((s) => s.type === "ImportNamespaceSpecifier");
  const named = keep.filter((s) => s.type === "ImportSpecifier");
  if (def) parts.push(def.local.name);
  if (ns) parts.push(`* as ${ns.local.name}`);
  if (named.length) {
    const list = named.map((s) => {
      const imported = s.imported.name ?? s.imported.value;
      return imported === s.local.name ? imported : `${imported} as ${s.local.name}`;
    });
    parts.push(`{ ${list.join(", ")} }`);
  }
  return `import ${parts.join(", ")} from ${JSON.stringify(node.source.value)};`;
}

export function stripServerCode(code: string, parse: (c: string) => any): string | null {
  const program = parse(code);
  const edits: Edit[] = [];

  for (const node of program.body) {
    if (node.type !== "ExportNamedDeclaration" || !node.declaration) continue;
    if (declaredNames(node.declaration).some((n) => SERVER_EXPORTS.has(n))) {
      edits.push({ start: node.start, end: node.end, text: "" });
    }
  }
  if (edits.length === 0) return null;

  const stripped = applyEdits(code, edits);
  const next = parse(stripped);
  const used = collectIdentifiers(next.body.filter((n: any) => n.type !== "ImportDeclaration"));

  const importEdits: Edit[] = [];
  for (const node of next.body) {
    if (node.type !== "ImportDeclaration") continue;
    const text = rebuildImport(node, used);
    if (text !== null) importEdits.push({ start: node.start, end: node.end, text });
  }
  return applyEdits(stripped, importEdits);
}

// Turns "export default X" in an island file into a wrapper, and keeps the raw
// component as __kilnRaw so the browser can hydrate it on its own.
export function islandCode(code: string, parse: (c: string) => any, islandId: string): string | null {
  const program = parse(code);
  const def = program.body.find((n: any) => n.type === "ExportDefaultDeclaration");
  if (!def) return null;

  const decl = def.declaration;
  let raw: string;
  const edits: Edit[] = [];

  if (decl.type === "FunctionDeclaration" && decl.id) {
    raw = decl.id.name;
    edits.push({ start: def.start, end: decl.start, text: "" });
  } else if (decl.type === "Identifier") {
    raw = decl.name;
    edits.push({ start: def.start, end: def.end, text: "" });
  } else {
    raw = "__KilnIslandRaw";
    edits.push({ start: def.start, end: decl.start, text: `const ${raw} = ` });
  }

  return (
    applyEdits(code, edits) +
    `\nimport { island as __kilnIsland } from "@kiln-js/core";\n` +
    `export const __kilnRaw = ${raw};\n` +
    `export default __kilnIsland(${JSON.stringify(islandId)}, ${raw});\n`
  );
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "dist") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, out);
    else if (/\.[jt]sx?$/.test(entry.name) && !SERVER_FILE.test(entry.name)) out.push(full);
  }
  return out;
}

const islandId = (file: string) => norm(path.relative(process.cwd(), file));

function islandFiles(appDir: string, cache: ScanCache): string[] {
  return sourceFiles(appDir).filter((f) => cache.isIsland(f));
}

// Runs after TypeScript and JSX compile, so the code is plain JavaScript.
function postPlugin(pagesDir: string, appDir: string, cache: ScanCache): Plugin {
  const pagesPrefix = norm(pagesDir) + "/";
  const appPrefix = norm(appDir) + "/";

  return {
    name: "kiln:compile-server-split",
    enforce: "post",

    transform(code, rawId, options) {
      const file = norm(rawId.split("?")[0]);
      if (!/\.[jt]sx?$/.test(file) || file.includes("/node_modules/")) return;

      const parse = (c: string) => this.parse(c) as any;
      let out = code;
      let changed = false;

      if (!options?.ssr && file.startsWith(pagesPrefix) && !SERVER_FILE.test(file) && /\b(loader|action|revalidate)\b/.test(out)) {
        const next = stripServerCode(out, parse);
        if (next !== null) {
          out = next;
          changed = true;
        }
      }

      if (file.startsWith(appPrefix) && !SERVER_FILE.test(file)) {
        const isIsland = cache.isIsland(file);
        if (isIsland) {
          const next = islandCode(out, parse, islandId(file));
          if (next !== null) {
            out = next;
            changed = true;
          }
        }
      }

      return changed ? { code: out, map: null } : undefined;
    },
  };
}

// ---- Routes, titles, islands, and the entry prelude -------------------------

const specialEntry = (r: SpecialRecord) =>
  `{ pattern: ${JSON.stringify(r.pattern)}, load: () => import(${JSON.stringify(r.file)}), layouts: [${r.layouts
    .map((f) => `() => import(${JSON.stringify(f)})`)
    .join(", ")}] }`;

function routesPlugin(pagesDir: string, apiDir: string, appDir: string, cache: ScanCache): Plugin {
  const pagesPrefix = norm(pagesDir) + "/";
  const apiPrefix = norm(apiDir) + "/";

  return {
    name: "kiln:routes",
    // Runs before Vite compiles JSX, so <kiln:title> is still visible.
    enforce: "pre",

    resolveId(source, _importer, options) {
      if (source === VIRTUAL) return RESOLVED;
      if (source === VIRTUAL_ISLANDS) return RESOLVED_ISLANDS;
      if (!options?.ssr && SERVER_FILE.test(source)) {
        this.error(`"${source}" is server-only and cannot be imported by client code.`);
      }
    },

    load(id, options) {
      const ssr = !!options?.ssr;

      if (id === RESOLVED_ISLANDS) {
        if (ssr) return "export default {};\n";
        const entries = islandFiles(appDir, cache).map(
          (f) => `${JSON.stringify(islandId(f))}: () => import(${JSON.stringify(norm(f))}).then((m) => ({ default: m.__kilnRaw }))`
        );
        return `export default {\n  ${entries.join(",\n  ")}\n};\n`;
      }

      if (id !== RESOLVED) return;

      const pages = cache.routes().map((r) => {
        const importable = ssr ? r.mode !== "client" : r.mode !== "server";
        const load = importable ? `() => import(${JSON.stringify(r.file)})` : "null";
        const layouts = r.layouts.map((f) => `() => import(${JSON.stringify(f)})`);
        return `{ pattern: ${JSON.stringify(r.pattern)}, mode: ${JSON.stringify(r.mode)}, load: ${load}, layouts: [${layouts.join(", ")}] }`;
      });

      const apis = ssr
        ? cache.api().map(
          (r) => `{ pattern: ${JSON.stringify(r.pattern)}, load: () => import(${JSON.stringify(r.file)}) }`
        )
        : [];

      const specials = ssr
        ? `{ errors: [${cache.specials("_error").map(specialEntry).join(", ")}], notFounds: [${cache.specials("_not-found").map(specialEntry).join(", ")}] }`
        : `{ errors: [], notFounds: [] }`;

      return (
        `export default [\n  ${pages.join(",\n  ")}\n];\n\n` +
        `export const api = [\n  ${apis.join(",\n  ")}\n];\n\n` +
        `export const specials = ${specials};\n`
      );
    },

    transform(code, rawId) {
      const file = norm(rawId.split("?")[0]);
      const isMarkdownModule = file.endsWith(".kiln-md.tsx");

      if (!isMarkdownModule && file.startsWith(pagesPrefix) && /\.(tsx|jsx)$/.test(file) && code.includes("<kiln:title")) {
        const rewritten = rewriteTitleTags(code);
        if (rewritten !== code) return { code: TITLE_IMPORT + rewritten, map: null };
      }

      if (ENTRY_FILE.test(file)) return { code: PRELUDE + code, map: null };
    },

    configureServer(server) {
      const isKilnFile = (file: string) => {
        const n = norm(file);
        return n.startsWith(pagesPrefix) || n.startsWith(apiPrefix) || n.startsWith(norm(appDir) + "/");
      };
      const refresh = (file: string) => {
        cache.invalidate(file);
        for (const id of [RESOLVED, RESOLVED_ISLANDS]) {
          const mod = server.moduleGraph.getModuleById(id);
          if (mod) server.moduleGraph.invalidateModule(mod);
        }
      };
      // A change only refreshes the cache. Adding or removing a file reloads the page,
      // because the route table changed.
      server.watcher.on("change", (file) => {
        if (isKilnFile(file)) refresh(file);
      });
      for (const event of ["add", "unlink"] as const) {
        server.watcher.on(event, (file) => {
          if (!isKilnFile(file)) return;
          refresh(file);
          server.ws.send({ type: "full-reload" });
        });
      }
    },
  };
}

export function kiln(opts: KilnOptions = {}): PluginOption[] {
  const root = opts.root ?? process.cwd();
  const fileCfg: KilnConfig = opts.skipConfig ? {} : loadKilnConfig(root);
  const pagesDir = path.resolve(root, opts.pagesDir ?? fileCfg.pagesDir ?? "app/pages");
  const apiDir = path.resolve(root, opts.apiDir ?? fileCfg.apiDir ?? "app/api");
  const appDir = path.resolve(root, opts.appDir ?? fileCfg.appDir ?? "app");
  const cache = createScanCache({ pagesDir, apiDir, appDir });
  const fromConfig = enabledAddons(fileCfg).map((addon) => ({
    name: addon.name,
    vite: addon.vite as KilnPluginSpec["vite"],
  }));
  const extra = [...fromConfig, ...(opts.plugins ?? [])].flatMap((p) => p.vite?.() ?? []);
  return [
    react(),
    routesPlugin(pagesDir, apiDir, appDir, cache),
    postPlugin(pagesDir, appDir, cache),
    ...extra,
  ];
}