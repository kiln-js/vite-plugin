# @kiln-js/vite-plugin

[![npm](https://img.shields.io/npm/v/%40kiln-js%2Fvite-plugin)](https://www.npmjs.com/package/@kiln-js/vite-plugin)
[![license](https://img.shields.io/npm/l/%40kiln-js%2Fvite-plugin)](LICENSE)

Part of the Kiln framework.

Part of [Kiln](https://github.com/kiln-js/kiln), a file-based server-side rendering framework for React and Vite.

## Install

```bash
bun add -d @kiln-js/vite-plugin
```

## Usage

```ts
import { defineConfig } from "vite";
import { kiln } from "@kiln-js/vite-plugin";

export default defineConfig({
  plugins: [...kiln({ pagesDir: "app/pages", apiDir: "app/api" })],
});
```

## What it provides

The route table (`virtual:kiln-routes`), the `<kiln:title>` rewrite, the entry prelude, and the server-only import guard.
The Kiln CLI calls `kiln()` for you, so add it yourself only when you run Vite without the CLI.

## Documentation

See the [Kiln repository](https://github.com/kiln-js/kiln) for the full API reference and guides.

## Development

This repository is generated from the Kiln monorepo. Make changes there, then run `scripts/publish-repo.ps1` to publish them here. Report issues in this repository, and send pull requests to the monorepo.

## License

MIT
