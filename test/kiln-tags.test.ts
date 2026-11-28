import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { kilnTagImports, rewriteKilnTags } from "../src/index";
import { loadKilnConfig } from "../src/config";
import { paramsOf, routeTypesSource } from "../src/routes-types";

describe("head tags in pages", () => {
  test("<kiln:title>, <kiln:meta> and <kiln:head> become Kiln components", () => {
    const code = `export default () => (
  <>
    <kiln:title>Hi</kiln:title>
    <kiln:meta name="description" content="x" />
    <kiln:head><link rel="canonical" href="/x" /></kiln:head>
  </>
);`;
    const out = rewriteKilnTags(code);
    expect(out).toContain("<KilnTitle>Hi</KilnTitle>");
    expect(out).toContain('<KilnMeta name="description" content="x" />');
    expect(out).toContain('<KilnHead><link rel="canonical" href="/x" /></KilnHead>');
    expect(out).not.toContain("kiln:");
  });

  test("the import lists only the components the page uses", () => {
    expect(kilnTagImports(`<KilnMeta name="x" />`)).toBe('import { Meta as KilnMeta } from "@kiln-js/core";\n');
    expect(kilnTagImports(`<KilnTitle>a</KilnTitle><KilnHead />`)).toBe(
      'import { Title as KilnTitle, Head as KilnHead } from "@kiln-js/core";\n'
    );
    expect(kilnTagImports("no head tags")).toBe("");
  });

  test("tags inside strings and comments are left alone", () => {
    const code = `const s = "<kiln:meta name='x' />"; // <kiln:head>\n<kiln:meta name="y" />`;
    const out = rewriteKilnTags(code);
    expect(out).toContain(`"<kiln:meta name='x' />"`);
    expect(out).toContain("// <kiln:head>");
    expect(out).toContain('<KilnMeta name="y" />');
  });
});

describe("generated route types", () => {
  test("paramsOf reads named and splat params", () => {
    expect(paramsOf("/blog/:slug/comments/:id")).toEqual(["slug", "id"]);
    expect(paramsOf("/docs/*path")).toEqual(["path"]);
    expect(paramsOf("/about")).toEqual([]);
  });

  test("the generated module lists each pattern with its params and exports href", () => {
    const src = routeTypesSource(["/", "/blog/:slug"], ["/api/users/:id"]);
    expect(src).toContain('"/": {};');
    expect(src).toContain('"/blog/:slug": { "slug": string };');
    expect(src).toContain('"/api/users/:id": { "id": string };');
    expect(src).toContain("export type KilnPage = keyof KilnPageParams;");
    expect(src).toContain("export function href<R extends KilnPage>(");
  });
});

describe("kiln.config.ts", () => {
  test("reads the default export from the project root", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kiln-config-"));
    fs.writeFileSync(
      path.join(dir, "kiln.config.ts"),
      `export default { pagesDir: "src/pages", types: { output: "gen/routes.ts" } };\n`
    );
    const config = loadKilnConfig(dir);
    expect(config.pagesDir).toBe("src/pages");
    expect(config.types).toEqual({ output: "gen/routes.ts" });
  });

  test("returns an empty config when the file is missing", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kiln-config-"));
    expect(loadKilnConfig(dir)).toEqual({});
  });
});
