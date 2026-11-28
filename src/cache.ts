import fs from "node:fs";
import {
    scanApi,
    scanRoutes,
    scanSpecials,
    type ApiRouteRecord,
    type RouteRecord,
    type SpecialRecord,
} from "@kiln-js/core/scan";

export interface CacheStats {
    hits: number;
    misses: number;
    invalidations: number;
}

export interface ScanCache {
    routes(): RouteRecord[];
    api(): ApiRouteRecord[];
    specials(kind: "_error" | "_not-found"): SpecialRecord[];
    isIsland(file: string): boolean;
    invalidate(file: string): void;
    stats(): CacheStats;
}

const ISLAND = /^\s*(?:\/\/[^\n]*\n\s*)*(["'])use island\1/;
const norm = (p: string) => p.replace(/\\/g, "/");

// Every cache created in this process. The dev dashboard reads their totals.
const registry = new Set<ScanCache>();

export function buildCacheStats(): CacheStats {
    const total: CacheStats = { hits: 0, misses: 0, invalidations: 0 };
    for (const cache of registry) {
        const s = cache.stats();
        total.hits += s.hits;
        total.misses += s.misses;
        total.invalidations += s.invalidations;
    }
    return total;
}

export function createScanCache(opts: { pagesDir: string; apiDir: string; appDir: string }): ScanCache {
    const pagesPrefix = norm(opts.pagesDir) + "/";
    const apiPrefix = norm(opts.apiDir) + "/";
    const memo = new Map<string, unknown>();
    const islandMemo = new Map<string, { key: string; value: boolean }>();
    let hits = 0;
    let misses = 0;
    let invalidations = 0;

    function memoized<T>(key: string, compute: () => T): T {
        if (memo.has(key)) {
            hits++;
            return memo.get(key) as T;
        }
        misses++;
        const value = compute();
        memo.set(key, value);
        return value;
    }

    const cache: ScanCache = {
        routes: () => memoized("routes", () => scanRoutes(opts.pagesDir)),
        api: () => memoized("api", () => scanApi(opts.apiDir)),
        specials: (kind) => memoized(`special:${kind}`, () => scanSpecials(opts.pagesDir, kind)),

        isIsland(file) {
            let key: string;
            try {
                const st = fs.statSync(file);
                key = `${st.mtimeMs}:${st.size}`;
            } catch {
                return false;
            }
            const cached = islandMemo.get(file);
            if (cached && cached.key === key) {
                hits++;
                return cached.value;
            }
            misses++;
            const value = ISLAND.test(fs.readFileSync(file, "utf8"));
            islandMemo.set(file, { key, value });
            return value;
        },

        invalidate(file) {
            const f = norm(file);
            let touched = false;
            if (f.startsWith(pagesPrefix)) {
                memo.delete("routes");
                for (const key of [...memo.keys()]) if (key.startsWith("special:")) memo.delete(key);
                touched = true;
            }
            if (f.startsWith(apiPrefix)) {
                memo.delete("api");
                touched = true;
            }
            islandMemo.delete(file);
            if (touched) invalidations++;
        },

        stats: () => ({ hits, misses, invalidations }),
    };

    registry.add(cache);
    return cache;
}