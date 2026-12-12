---
name: esbuild-compressor
description: Configure and troubleshoot @adaskothebeast/esbuild-compressor to pre-compress build assets (.gz, .br, .zst) and generate AVIF/WebP images via its Nx executor, post-build CLI, compressDirectory API, or esbuild plugin. Use when setting up static asset compression or image variants in esbuild, Angular, or Nx projects.
license: MIT
metadata:
  package: '@adaskothebeast/esbuild-compressor'
  version: '3.0.0'
---

# esbuild-compressor Integration Guide

Use `@adaskothebeast/esbuild-compressor` to pre-compress static web assets (`.gz`, `.br`, optional `.zst`) using Node's built-in `zlib` and optionally generate `.avif` / `.webp` variants via `sharp`.

## 1. Choose the Right Integration Mode

Inspect the target repository first (`package.json`, `project.json`, `angular.json`, or esbuild scripts) and select exactly one mode:

1. **Angular `@nx/angular:application` in an Nx workspace:**
   Use the native **Nx Executor** (`@adaskothebeast/esbuild-compressor:compress`).
   - Do **not** attach `compressionPlugin` to `@nx/angular:application`; Angular runs multiple stages and produces `index.html` and copied `assets` outside a single JS bundle.
   - Note that `@nx/angular:application` writes browser assets to `<outputPath>/browser` (verify the actual `outputPath` in `project.json` or `angular.json`).
2. **Non-Nx multi-stage build, Angular CLI (`angular.json`), or static site:**
   Use the **Post-build CLI** (`esbuild-compressor` with auto-discovered `esbuild-compressor.config.{cjs,mjs,js,json}`, `--config <file>`, or `--directory <dir> [flags]`).
3. **Custom Node build pipeline / post-build script:**
   Use the **Programmatic API** (`compressDirectory()`).
4. **Standalone `esbuild.build()` or Nx `@nx/angular:browser-esbuild`:**
   Use the **esbuild Plugin** (`compressionPlugin()`). It supports both default `write: true` (automatically enables `metafile` and writes sidecars beside emitted files) and `write: false` (appends to in-memory `result.outputFiles`), including optional `imageFormats`.

## 2. Workflow A: Nx Executor (`@adaskothebeast/esbuild-compressor:compress`)

### Step 1: Install the package

Install as a dev dependency using the repository's existing package manager (`yarn`, `npm`, or `pnpm`):

```bash
yarn add --dev @adaskothebeast/esbuild-compressor
```

### Step 2: Wire into `project.json`

Remove any legacy `esbuild-compressor` entry from the Angular target's `options.plugins`, then pick one target pattern:

- **Option 1 (Recommended — separate cached `compress` target):**

  ```json
  {
    "targets": {
      "compress": {
        "executor": "@adaskothebeast/esbuild-compressor:compress",
        "dependsOn": ["build"],
        "cache": true,
        "outputs": ["{workspaceRoot}/dist/apps/ui/browser"],
        "options": {
          "directory": "dist/apps/ui/browser",
          "extensions": [".js", ".css", ".html", ".json", ".svg"],
          "skipFilesPattern": "env-config.*\\.js$",
          "threshold": 1024,
          "skipIfLarger": true,
          "skipUpToDate": true,
          "imageFormats": {
            "avif": { "quality": 50 },
            "webp": { "quality": 75 }
          }
        }
      }
    }
  }
  ```

- **Option 2 (Keep `nx build <app>` as the single entry point):**
  1. Rename the existing Angular `build` target to `application-build` (preserve all existing options and `configurations`).
  2. Add a `compress` target using `@adaskothebeast/esbuild-compressor:compress`.
  3. Add a wrapper `build` target using `nx:run-commands` with **`"parallel": false`** (critical: `nx:run-commands` defaults to `parallel: true`), `"cache": true`, `"outputs": ["{workspaceRoot}/dist/apps/<app>"]`, running `application-build:production` followed by `compress` in the `production` configuration and only `application-build:development` in `development`.
  4. Update `serve.options.buildTarget` (and `serve.configurations.*.buildTarget`) from `<app>:build` to `<app>:application-build`.

Additional executor options: `skipUpToDate` (mtime-based incremental skipping), `dryRun`, `followSymlinks`, and `verbose`.

## 3. Workflow B: Post-build CLI

Use direct flags for simple setups:

```bash
esbuild-compressor \
  --directory dist/apps/ui/browser \
  --extensions .js,.css,.html,.json,.svg \
  --skip 'env-config.*\.js$' \
  --threshold 1024 \
  --skip-if-larger \
  --skip-up-to-date \
  --avif-quality 50 \
  --webp-quality 75 \
  --verbose
```

Supported reporting and safety flags: `--dry-run`, `--skip-up-to-date`, `--follow-symlinks`, `--verbose`, `-q` / `--quiet`, and `--json` (`--verbose`, `--quiet`, and `--json` are mutually exclusive).

Or create a config file (`.cjs`, native ESM `.mjs`, `.js`, or `.json` with optional `$schema`). If you name it `esbuild-compressor.config.{cjs,mjs,js,json}` in the working directory, running `esbuild-compressor` with no flags auto-discovers it; otherwise pass `--config <path>` (additional CLI flags override values from the file):

```js
// esbuild-compressor.config.mjs (or `module.exports = { ... }` in .cjs)
/** @type {import('@adaskothebeast/esbuild-compressor').DirectoryCompressionOptions} */
export default {
  directory: 'dist/apps/ui/browser',
  extensions: ['.js', '.css', '.html', '.json', '.svg'],
  skipFilesPattern: /env-config.*\.js$/,
  threshold: 1024,
  skipIfLarger: true,
  skipUpToDate: true,
  gzipOptions: { level: 9 },
  brotliOptions: {
    params: { BROTLI_PARAM_QUALITY: 11 },
  },
  // Enable zstd only if the target web server serves .zst with Content-Encoding: zstd
  // zstd: true,
  imageExtensions: ['.png', '.jpg', '.jpeg'],
  imageFormats: {
    avif: { quality: 50 },
    webp: { quality: 75 },
  },
};
```

## 4. Workflow C: Programmatic API (`compressDirectory`)

```ts
import { compressDirectory } from '@adaskothebeast/esbuild-compressor';

const result = await compressDirectory({
  directory: 'dist/public',
  extensions: ['.js', '.mjs', '.css', '.html', '.svg', '.json'],
  skipFilesPattern: /env-config.*\.js$/,
  filter: (relativePath) => !relativePath.startsWith('internal/'),
  threshold: 1024,
  skipIfLarger: true,
  skipUpToDate: true,
  dryRun: false,
  followSymlinks: false,
  gzip: true,
  brotli: true,
  imageFormats: {
    avif: { quality: 50 },
    webp: { quality: 75 },
  },
});

// Returns { compressedFiles, imageFiles, skippedFiles, entries, stats }
console.log(result.stats);
```

`compressDirectory()` also accepts `signal?: AbortSignal` for cooperative cancellation.

## 5. Workflow D: esbuild Plugin

### Standalone `esbuild.build()`

Works automatically with esbuild's default `write: true` (via `metafile`) as well as `write: false` (mutates `result.outputFiles` in memory), and skips compression if esbuild reports build errors:

```ts
import compressionPlugin from '@adaskothebeast/esbuild-compressor';
import * as esbuild from 'esbuild';

await esbuild.build({
  entryPoints: ['src/index.ts'],
  bundle: true,
  outdir: 'dist',
  plugins: [
    compressionPlugin({
      extensions: ['.js', '.css', '.html'],
      skipFilesPattern: /env-config.*\.js$/,
      threshold: 1024,
      skipIfLarger: true,
    }),
  ],
});
```

### Nx `@nx/angular:browser-esbuild`

Add to `targets.build.options.plugins` in `project.json`:

```json
{
  "path": "node_modules/@adaskothebeast/esbuild-compressor/src/lib/esbuild-compressor.js",
  "options": {
    "extensions": [".js", ".css", ".html"],
    "skipFilesPattern": "env-config.*\\.js$"
  }
}
```

## 6. Critical Invariants & Common Pitfalls

Check these before finishing any integration:

1. **Fail-closed validation & mandatory leading dots:** Use `['.js', '.css']`, never `['js', 'css']`. Missing leading dots, invalid types/ranges (`threshold`, `concurrency`, booleans, `skipFilesPattern`, `filter`), missing/non-directory `directory`, and unknown CLI config keys throw errors immediately. Extension matching uses `path.extname(...).toLowerCase()` across all modes.
2. **`nx:run-commands` runs in parallel by default:** Always set `"parallel": false` when chaining build + compression inside a single `nx:run-commands` target.
3. **Brotli `params` merges onto defaults:** Passing `brotliOptions: { params: { BROTLI_PARAM_QUALITY: 9 } }` keeps `BROTLI_PARAM_MODE: 1` (text mode) unless explicitly overridden. Only `brotliOptions.params` is read.
4. **`threshold` and `skipIfLarger` defaults:** Default to `0` and `false`; for production web apps, prefer `threshold: 1024` and `skipIfLarger: true`. Note that `skipIfLarger` applies to both text variants (`.gz`, `.br`, `.zst`) and image variants (`.avif`, `.webp`), while `threshold` applies only to text compression.
5. **Zstandard (`zstd`) requirements and server caveat:**
   - Disabled by default; passing `zstdOptions` implies `zstd: true`, while `zstd: false` always disables it.
   - Requires Node.js `22.15+` or `24+` (`zlib.zstdCompress`); older runtimes warn and skip `.zst` without failing.
   - Mainline nginx lacks a `zstd_static` module. Do **not** enable `zstd` unless the user asked for it or uses a server configured to serve `.zst` with `Content-Encoding: zstd` (such as Caddy, Envoy, or custom nginx `try_files`). Keep Gzip and Brotli enabled as fallback unless told otherwise.
6. **Image conversion is opt-in:** `imageExtensions` defaults to `['.png', '.jpg', '.jpeg']`, but `.avif` / `.webp` files are written **only** when `imageFormats.avif` / `imageFormats.webp` is provided.
7. **`skipFilesPattern` & `filter` semantics:**
   - Matched against POSIX-normalized paths (forward slashes `/`) and skip both text compression and image conversion.
   - Directory/CLI/Nx executor mode matches relative to `directory`; plugin mode matches the esbuild output path.
   - `skipFilesPattern` accepts a `string` or `RegExp` (stateful `g`/`y` flags are stripped automatically). Escape backslashes twice in JSON (`"env-config.*\\.js$"`).
8. **Symlinks are not followed by default:** Enable `followSymlinks: true` only when needed; `realpath` cycle detection prevents loops and broken symlinks log a warning and are skipped.

## 7. Verification Checklist

After applying the configuration:

1. Run the project's build and compression command (or use `--dry-run --verbose` / `--json` to verify planned outputs and byte savings).
2. Inspect the output directory to verify expected `.gz` and `.br` files (and `.zst` / `.avif` / `.webp` if configured) exist alongside source files.
3. Verify any file matching `skipFilesPattern` or `filter` has **no** compressed or converted sibling files.
4. If the user's `serve` target was updated (Nx Option 2), verify `serve` still points to the native Angular builder target.
