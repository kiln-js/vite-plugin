import { describe, expect, test } from "bun:test";
import * as acorn from "acorn";
import { actionStubs } from "../src/index";

const parse = (code: string) => acorn.parse(code, { ecmaVersion: "latest", sourceType: "module" });

const source = `
import { db } from "../lib/db";
"use server";
export async function addTodo(input) {
  return db.todos.insert(input.title);
}
export const removeTodo = async (id) => db.todos.delete(id);
`;

describe("actionStubs", () => {
  test("each exported function becomes a stub that calls the server", () => {
    const out = actionStubs(source, parse, "actions/todos.ts");

    expect(out).toContain('import { callAction as __kilnCall } from "@kiln-js/client";');
    expect(out).toContain('export async function addTodo(input) {');
    expect(out).toContain('return __kilnCall("actions/todos.ts#addTodo", input);');
    expect(out).toContain('export async function removeTodo(input) {');
    expect(out).toContain('return __kilnCall("actions/todos.ts#removeTodo", input);');
  });

  test("server code and its imports are left out of the browser stub", () => {
    const out = actionStubs(source, parse, "actions/todos.ts");

    expect(out).not.toContain("db");
    expect(out).not.toContain("../lib/db");
    expect(out).not.toContain("todos.insert");
  });

  test("export lists with renames produce stubs under the exported name", () => {
    const out = actionStubs(
      `"use server";\nasync function make() { return 1; }\nasync function drop() { return 2; }\nexport { make, drop as remove };`,
      parse,
      "actions/x.ts"
    );

    expect(out).toContain('export async function make(input)');
    expect(out).toContain('__kilnCall("actions/x.ts#make", input)');
    expect(out).toContain('export async function remove(input)');
    expect(out).toContain('__kilnCall("actions/x.ts#remove", input)');
    expect(out).not.toContain("drop");
  });

  test("a default export is a build error", () => {
    expect(() => actionStubs(`"use server";\nexport default async function () {}`, parse, "actions/bad.ts")).toThrow(
      /actions\/bad\.ts: "use server" modules export named functions only/
    );
  });

  test("export * is a build error", () => {
    expect(() => actionStubs(`"use server";\nexport * from "./other";`, parse, "actions/bad.ts")).toThrow(
      /cannot re-export with "export \*"/
    );
  });
});
