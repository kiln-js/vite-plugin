// packages/vite-plugin/src/index.ts
import path from "node:path";
import react from "@vitejs/plugin-react";
import type { Plugin, PluginOption } from "vite";
import { scanRoutes, scanApi } from "@kiln-js/core/scan";

const VIRTUAL = "virtual:kiln-routes";
const RESOLVED = "\0" + VIRTUAL;
const SERVER_FILE = /\.server(\.[jt]sx?)?$/;
const ENTRY_FILE = /[\\/](app|\.kiln)[\\/](client|server)\.(tsx|ts|jsx|js)$/;

const PRELUDE = `import __kilnRoutes, { api as __kilnApi } from "${VIRTUAL}";
globalThis.__KILN_ROUTES__ = __kilnRoutes;
globalThis.__KILN_API__ = __kilnApi;
`;

const TITLE_IMPORT = `import { Title as KilnTitle } from "@kiln-js/core";\n`;
const norm = (p: string) => p.replace(/\\/g, "/");

// A plugin adds Vite plugins to a Kiln app. Packages such as @kiln-js/md export one.
export interface KilnPlugin {
  name: string;
  vite?: () => PluginOption[];
}

export interface KilnConfig {
  plugins?: KilnPlugin[];
}

export interface KilnOptions {
  pagesDir?: string;
  apiDir?: string;
}

// Identity helper that gives kiln.config.ts type checking and autocomplete.
export function defineConfig<T extends KilnConfig>(config: T): T {
  return config;
}

function routesPlugin(pagesDir: string, apiDir: string): Plugin {
  const pagesPrefix = norm(pagesDir) + "/";
  const apiPrefix = norm(apiDir) + "/";

  return {
    name: "kiln:routes",
    enforce: "pre",

    resolveId(source, _importer, options) {
      if (source === VIRTUAL) return RESOLVED;
      if (!options?.ssr && SERVER_FILE.test(source)) {
        this.error(`"${source}" is server-only and cannot be imported by client code.`);
      }
    },

    load(id, options) {
      if (id !== RESOLVED) return;
      const ssr = !!options?.ssr;

      const pages = scanRoutes(pagesDir).map((r) => {
        const importable = ssr ? r.mode !== "client" : r.mode !== "server";
        const load = importable ? `() => import(${JSON.stringify(r.file)})` : "null";
        const layouts = r.layouts.map((f) => `() => import(${JSON.stringify(f)})`);
        return `{ pattern: ${JSON.stringify(r.pattern)}, mode: ${JSON.stringify(r.mode)}, load: ${load}, layouts: [${layouts.join(", ")}] }`;
      });

      // API handlers are server-only, so the client bundle gets an empty list.
      const apis = ssr
        ? scanApi(apiDir).map(
          (r) => `{ pattern: ${JSON.stringify(r.pattern)}, load: () => import(${JSON.stringify(r.file)}) }`
        )
        : [];

      return `export default [\n  ${pages.join(",\n  ")}\n];\n\nexport const api = [\n  ${apis.join(",\n  ")}\n];\n`;
    },

    transform(code, rawId) {
      const id = rawId.split("?")[0];
      const file = norm(id);

      if (file.startsWith(pagesPrefix) && /\.(tsx|jsx)$/.test(file) && code.includes("<kiln:title")) {
        const rewritten = code
          .replace(/<kiln:title>/g, "<KilnTitle>")
          .replace(/<\/kiln:title>/g, "</KilnTitle>");
        return { code: TITLE_IMPORT + rewritten, map: null };
      }

      if (ENTRY_FILE.test(file)) {
        return { code: PRELUDE + code, map: null };
      }
    },

    configureServer(server) {
      const onChange = (file: string) => {
        const f = norm(file);
        if (!f.startsWith(pagesPrefix) && !f.startsWith(apiPrefix)) return;
        const mod = server.moduleGraph.getModuleById(RESOLVED);
        if (mod) server.moduleGraph.invalidateModule(mod);
        server.ws.send({ type: "full-reload" });
      };
      server.watcher.on("add", onChange);
      server.watcher.on("unlink", onChange);
    },
  };
}

export function kiln(opts: KilnOptions = {}): PluginOption[] {
  const pagesDir = path.resolve(opts.pagesDir ?? "app/pages");
  const apiDir = path.resolve(opts.apiDir ?? "app/api");
  return [react(), routesPlugin(pagesDir, apiDir)];
}