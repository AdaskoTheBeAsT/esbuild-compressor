# 📦 esbuild-compressor

Pre-compress build assets into `.gz`, `.br`, and optional `.zst` variants, plus generate `.avif` and `.webp` images, from esbuild output or any completed build directory.

Published as [`@adaskothebeast/esbuild-compressor`](https://www.npmjs.com/package/@adaskothebeast/esbuild-compressor) · [Changelog](https://github.com/AdaskoTheBeAsT/esbuild-compressor/blob/main/CHANGELOG.md) · Built as an Nx library · Zero external compression binaries required.

---

## ⚡ Which mode should I use?

Pick the mode that matches your build pipeline:

| Mode                                                               | Best for                                                      | Output                                          | AVIF / WebP | Key requirement                                            |
| ------------------------------------------------------------------ | ------------------------------------------------------------- | ----------------------------------------------- | ----------- | ---------------------------------------------------------- |
| 🧩 **Nx Executor** (`@adaskothebeast/esbuild-compressor:compress`) | Angular (`@nx/angular:application`), Nx workspaces            | Writes next to source files                     | ✅ Yes      | Configured directly in `project.json`                      |
| 🖥️ **Post-build CLI** (`esbuild-compressor`)                       | Any multi-stage build, Angular CLI, static sites, CI scripts  | Writes next to source files                     | ✅ Yes      | Auto-discovers config, `--config <file>`, or `--directory` |
| 🔧 **Programmatic API** (`compressDirectory()`)                    | Custom Node build scripts, post-build hooks                   | Writes next to source files                     | ✅ Yes      | Pass `{ directory, ... }`                                  |
| ⚡ **esbuild Plugin** (`compressionPlugin()`)                      | Standalone `esbuild.build()` or `@nx/angular:browser-esbuild` | Disk (`write: true`) or memory (`write: false`) | ✅ Yes      | Single-stage esbuild outputs                               |

> 💡 **Rule of thumb:** If your build writes files across multiple stages (like Angular's `@nx/angular:application` builder, which emits `index.html`, copied `assets`, and global CSS outside a single JS bundle), use the **Nx Executor**, **Post-build CLI**, or **`compressDirectory()`**.

---

## ✨ Features & algorithms

- 🗜️ **Built-in Node `zlib` compression:** No external `gzip`, `brotli`, or `zstd` binaries needed.
- 🎛️ **Independent toggles:** Enable or disable Gzip, Brotli, and Zstandard individually.
- 🖼️ **Modern image conversion:** Generate `.avif` and `.webp` variants from `.png` / `.jpg` / `.jpeg` via [`sharp`](https://sharp.pixelplumbing.com/) in every mode (directory, CLI, Nx executor, and esbuild plugin).
- 🚀 **Bounded parallel processing:** Processes files concurrently using available CPU cores (`concurrency` option) while keeping output lists deterministic.
- 📏 **Smart size controls:** Optional `threshold` (skip small text files) and `skipIfLarger` (omit `.gz`, `.br`, `.zst`, `.avif`, or `.webp` variants that are not smaller than the original).
- ♻️ **Incremental & safe workflows:** Skip already-fresh outputs with `skipUpToDate`, preview savings without writing via `dryRun`, follow symlinks safely with `followSymlinks` (`realpath` cycle detection), and cancel cleanly with `AbortSignal`.
- 🎯 **Selective filtering & strict validation:** Case-insensitive extensions, `skipFilesPattern` (`string` or `RegExp`), programmatic `filter` callback, and fail-closed option/config validation.
- 📊 **Rich metrics & CLI output modes:** `compressDirectory()` returns per-file byte entries and aggregate savings (`stats`), and the CLI supports default, `--verbose`, `--quiet`, and `--json` output.
- 🔷 **TypeScript-first + native Nx executor:** Ships full `.d.ts` definitions and `@adaskothebeast/esbuild-compressor:compress` with JSON Schema validation.

| Algorithm     | Flag     | Default     | Default setting                              | Output       | Runtime requirement       |
| ------------- | -------- | ----------- | -------------------------------------------- | ------------ | ------------------------- |
| **Gzip**      | `gzip`   | ✅ enabled  | `level: 9` (`Z_BEST_COMPRESSION`)            | `<file>.gz`  | Any Node.js               |
| **Brotli**    | `brotli` | ✅ enabled  | Quality `11`, text mode (`BROTLI_MODE_TEXT`) | `<file>.br`  | Any Node.js               |
| **Zstandard** | `zstd`   | ⚪ disabled | Compression level `19`                       | `<file>.zst` | Node.js `22.15+` or `24+` |

Default compressible extensions: `.js`, `.mjs`, `.cjs`, `.css`, `.html`, `.svg`, `.txt`, `.json`.

---

## 🚀 Installation

Install as a dev dependency:

```bash
# Yarn
yarn add --dev @adaskothebeast/esbuild-compressor

# npm
npm install --save-dev @adaskothebeast/esbuild-compressor

# pnpm
pnpm add -D @adaskothebeast/esbuild-compressor
```

> 📌 **Peer & runtime notes:** `esbuild` (`^0.28.1`) is a peer dependency; `sharp` is included as a direct dependency for image conversion. Zstandard (`.zst`) uses Node's built-in `zlib.zstdCompress` (Node.js `22.15+` / `24+`) and skips gracefully with a warning on older Node versions.

---

## 🧭 Usage

### 🖥️ 1. Post-build CLI (auto-discovery, config file, or direct flags)

#### Option A: Direct CLI flags (no config file needed)

```bash
yarn esbuild-compressor \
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

Run `esbuild-compressor --help` to see all supported flags:

- **Input & config:** `-c, --config <path>`, `-d, --directory <dir>`
- **Compression & filtering:** `--extensions <list>`, `--skip` / `--skip-files-pattern <regex>`, `--gzip` / `--no-gzip`, `--brotli` / `--no-brotli`, `--zstd` / `--no-zstd`, `--threshold <bytes>`, `--skip-if-larger`, `--concurrency <n>`
- **Directory behavior:** `--skip-up-to-date`, `--dry-run`, `--follow-symlinks`
- **Images:** `--image-extensions <list>`, `--avif-quality <1-100>`, `--webp-quality <1-100>`
- **Reporting (mutually exclusive):** `--verbose`, `-q, --quiet`, `--json`

#### Option B: Config file (`.cjs`, `.mjs`, `.js`, or `.json`) & auto-discovery

When neither `--config` nor `--directory` is passed, the CLI automatically searches the current working directory for the first matching file:

1. `esbuild-compressor.config.cjs`
2. `esbuild-compressor.config.mjs`
3. `esbuild-compressor.config.js`
4. `esbuild-compressor.config.json`

Create either a CommonJS config (`esbuild-compressor.config.cjs`) or a native ESM config (`esbuild-compressor.config.mjs`):

```js
// esbuild-compressor.config.mjs (or use `module.exports = { ... }` in .cjs)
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
    params: {
      BROTLI_PARAM_QUALITY: 11,
      BROTLI_PARAM_MODE: 1,
    },
  },
  // Optional: check web server support before enabling (see zstd note below).
  // zstd: true,
  // zstdOptions: { params: { ZSTD_c_compressionLevel: 22 } },
  imageExtensions: ['.png', '.jpg', '.jpeg'],
  imageFormats: {
    avif: { quality: 50 },
    webp: { quality: 75 },
  },
};
```

Then run the CLI after your build finishes (any extra CLI flags override values from the config file):

```bash
# Auto-discovers esbuild-compressor.config.{cjs,mjs,js,json}
yarn esbuild-compressor

# Explicit config path
yarn esbuild-compressor --config tools/compression.config.cjs

# Preview what would be generated without writing files
yarn esbuild-compressor --dry-run --verbose

# Machine-readable JSON report for CI / bundle-size budgets
npx esbuild-compressor --config tools/compression.config.cjs --json
```

Default CLI summary output:

```text
Generated 12 compressed and 4 image files.
```

With `--verbose`:

```text
  main.js.gz (142500 B -> 41210 B, saved 71.1%)
  main.js.br (142500 B -> 35890 B, saved 74.8%)
  assets/hero.avif (98200 B -> 24110 B, saved 75.4%)
Summary: scanned 8 file(s), skipped 1, up-to-date outputs 0, saved 282090 B (73.6%).
Generated 2 compressed and 1 image files.
```

> 💡 Config files support `.cjs`, native ESM `.mjs`, `.js` (CommonJS or `"type": "module"` ESM), and `.json` (optional `$schema` keys are ignored automatically). Unknown config keys and non-object exports fail fast with a clear error to catch typos early.

---

### 🧩 2. Programmatic API (`compressDirectory`)

Call `compressDirectory()` directly from any Node.js or TypeScript build script:

```ts
import { compressDirectory } from '@adaskothebeast/esbuild-compressor';

const controller = new AbortController();

const result = await compressDirectory({
  directory: 'dist/public',
  extensions: ['.js', '.css', '.html', '.svg', '.json'],
  skipFilesPattern: /env-config.*\.js$/,
  filter: (relativePath) => !relativePath.startsWith('internal/'),
  threshold: 1024,
  skipIfLarger: true,
  skipUpToDate: true,
  dryRun: false,
  followSymlinks: false,
  concurrency: 4,
  signal: controller.signal,
  gzip: true,
  brotli: true,
  zstd: false,
  imageFormats: {
    avif: { quality: 50 },
    webp: { quality: 75 },
  },
});

console.log('Compressed:', result.compressedFiles);
console.log('Images:', result.imageFiles);
console.log('Skipped:', result.skippedFiles);
console.log('Stats:', result.stats);
```

`compressDirectory()` returns a `Promise<DirectoryCompressionResult>`:

```ts
type DirectoryCompressionResult = {
  compressedFiles: string[];
  imageFiles: string[];
  skippedFiles: string[];
  entries: Array<{
    sourcePath: string;
    outputPath: string;
    kind: 'compressed' | 'image';
    originalBytes: number;
    outputBytes: number;
  }>;
  stats: {
    scannedFiles: number;
    skippedFiles: number;
    upToDateOutputs: number;
    totalOriginalBytes: number;
    totalOutputBytes: number;
    savedBytes: number;
  };
};
```

---

### ⚡ 3. esbuild Plugin

#### Standalone esbuild (works with default `write: true` or `write: false`)

`compressionPlugin()` works out of the box with esbuild's default `write: true`: it automatically enables `metafile` on the build, reads emitted files from `result.metafile.outputs`, and writes `.gz`, `.br`, optional `.zst`, and optional `.avif`/`.webp` variants directly beside them on disk. If esbuild reports build errors, compression is skipped automatically.

```ts
import compressionPlugin from '@adaskothebeast/esbuild-compressor';
import * as esbuild from 'esbuild';

await esbuild.build({
  entryPoints: ['src/index.ts'],
  bundle: true,
  minify: true,
  outdir: 'dist',
  loader: { '.png': 'file' },
  plugins: [
    compressionPlugin({
      extensions: ['.js', '.css', '.html'],
      skipFilesPattern: /env-config.*\.js$/,
      threshold: 1024,
      skipIfLarger: true,
      gzipOptions: { level: 9 },
      brotliOptions: {
        params: {
          BROTLI_PARAM_QUALITY: 11,
        },
      },
      imageFormats: {
        avif: { quality: 50 },
        webp: { quality: 75 },
      },
    }),
  ],
});
```

When you explicitly configure `write: false`, the plugin switches to in-memory mode and appends all compressed and image `OutputFile` entries directly to `result.outputFiles` without touching disk.

#### Nx `@nx/angular:browser-esbuild`

For single-stage pipelines managed by `@nx/angular:browser-esbuild`, register the plugin in `project.json`:

```json
{
  "targets": {
    "build": {
      "executor": "@nx/angular:browser-esbuild",
      "options": {
        "plugins": [
          {
            "path": "node_modules/@adaskothebeast/esbuild-compressor/src/lib/esbuild-compressor.js",
            "options": {
              "extensions": [".js", ".css", ".html"],
              "skipFilesPattern": "env-config.*\\.js$",
              "gzipOptions": {
                "level": 9
              },
              "brotliOptions": {
                "params": {
                  "BROTLI_PARAM_QUALITY": 11
                }
              }
            }
          }
        ],
        "outputPath": "dist/apps/ui"
      }
    }
  }
}
```

---

### 🅰️ 4. Nx Angular `@nx/angular:application` integration

Angular's `@nx/angular:application` builder writes JavaScript, global CSS, `index.html`, and copied static assets across separate stages into `<outputPath>/browser`. Because non-esbuild steps produce `index.html` and copied assets, run compression after the application build finishes.

Remove any `esbuild-compressor` entry from the Angular target's `plugins` array, then choose one of the two patterns below:

#### Option A (Recommended): Native Nx executor (`@adaskothebeast/esbuild-compressor:compress`)

Configure compression directly in your application's `project.json` with full JSON Schema validation, Nx caching, and no extra config file:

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
        "gzipOptions": { "level": 9 },
        "brotliOptions": {
          "params": { "BROTLI_PARAM_QUALITY": 11 }
        },
        "imageExtensions": [".png", ".jpg", ".jpeg"],
        "imageFormats": {
          "avif": { "quality": 50 },
          "webp": { "quality": 75 }
        },
        "verbose": false
      }
    }
  }
}
```

Run `nx run ui:compress` to build `ui` and generate `.gz`, `.br`, optional `.zst`, `.avif`, and `.webp` files alongside the browser assets. Relative `directory` paths are resolved from the Nx workspace root. The executor also supports `skipUpToDate`, `dryRun`, `followSymlinks`, and `verbose`.

#### Option B: Keep `nx build ui` as the single command

Rename your existing Angular `build` target to `application-build`, then wrap it with a sequential `nx:run-commands` `build` target (note `"parallel": false`, because `nx:run-commands` runs `commands` in parallel by default):

```json
{
  "targets": {
    "application-build": {
      "executor": "@nx/angular:application",
      "options": {
        "browser": "apps/ui/src/main.ts",
        "outputPath": "dist/apps/ui",
        "tsConfig": "apps/ui/tsconfig.app.json"
      }
    },
    "compress": {
      "executor": "@adaskothebeast/esbuild-compressor:compress",
      "options": {
        "directory": "dist/apps/ui/browser",
        "extensions": [".js", ".css", ".html", ".json", ".svg"],
        "skipFilesPattern": "env-config.*\\.js$",
        "threshold": 1024,
        "skipIfLarger": true,
        "imageFormats": {
          "avif": { "quality": 50 },
          "webp": { "quality": 75 }
        }
      }
    },
    "build": {
      "executor": "nx:run-commands",
      "cache": true,
      "outputs": ["{workspaceRoot}/dist/apps/ui"],
      "defaultConfiguration": "production",
      "options": {
        "parallel": false
      },
      "configurations": {
        "production": {
          "commands": ["nx run ui:application-build:production", "nx run ui:compress"]
        },
        "development": {
          "commands": ["nx run ui:application-build:development"]
        }
      }
    }
  }
}
```

> 💡 Keep all existing Angular options and `configurations` on `application-build`. If your `serve` target references `buildTarget`, update it to `ui:application-build` (and `ui:application-build:production` / `ui:application-build:development` in `serve.configurations`) so the dev server continues calling the native Angular builder.

---

## ⚙️ Configuration reference

### Shared options (`CompressionPluginOptions`)

Supported by `compressionPlugin()`, `compressDirectory()`, the CLI, and `@adaskothebeast/esbuild-compressor:compress`:

| Option             | Type                                         | Default                                                             | Description                                                                        |
| ------------------ | -------------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `extensions`       | `string[]`                                   | `['.js', '.mjs', '.cjs', '.css', '.html', '.svg', '.txt', '.json']` | Eligible file extensions (**must include the leading dot**, case-insensitive).     |
| `gzip`             | `boolean`                                    | `true`                                                              | Emit `<file>.gz`. Set to `false` to skip Gzip.                                     |
| `gzipOptions`      | `zlib.ZlibOptions`                           | `{ level: 9 }`                                                      | Options passed to Node's `zlib.gzip`.                                              |
| `brotli`           | `boolean`                                    | `true`                                                              | Emit `<file>.br`. Set to `false` to skip Brotli.                                   |
| `brotliOptions`    | `{ params?: Record<string, number> }`        | `{ params: { BROTLI_PARAM_QUALITY: 11, BROTLI_PARAM_MODE: 1 } }`    | Brotli `params` (named or numeric keys), merged onto defaults.                     |
| `zstd`             | `boolean`                                    | `false`                                                             | Emit `<file>.zst`. Opt-in.                                                         |
| `zstdOptions`      | `{ params?: Record<string, number> }`        | `{ params: { ZSTD_c_compressionLevel: 19 } }`                       | Zstandard `params`. Providing this implies `zstd: true` unless `zstd: false`.      |
| `skipFilesPattern` | `string \| RegExp`                           | `undefined`                                                         | Regex pattern for files to skip completely (use `string` in JSON / Nx schemas).    |
| `filter`           | `(normalizedPath: string) => boolean`        | `undefined`                                                         | Custom predicate (JS/TS API & JS configs). Return `false` to skip a file.          |
| `threshold`        | `number`                                     | `0`                                                                 | Minimum file size in bytes required before text compression runs.                  |
| `skipIfLarger`     | `boolean`                                    | `false`                                                             | Omit any `.gz`, `.br`, `.zst`, `.avif`, or `.webp` output `>=` original file size. |
| `concurrency`      | `number`                                     | `os.availableParallelism()`                                         | Maximum number of files processed concurrently (positive integer).                 |
| `imageExtensions`  | `string[]`                                   | `['.png', '.jpg', '.jpeg']`                                         | Image extensions eligible for conversion (case-insensitive, leading dot).          |
| `imageFormats`     | `{ avif?: AvifOptions; webp?: WebpOptions }` | `undefined`                                                         | **Opt-in** Sharp options. Image conversion only runs for configured formats.       |

### Directory, CLI & Nx executor options (`DirectoryCompressionOptions` & `CompressExecutorOptions`)

Extends `CompressionPluginOptions`:

| Option           | Type          | Default      | Description                                                                              |
| ---------------- | ------------- | ------------ | ---------------------------------------------------------------------------------------- |
| `directory`      | `string`      | **required** | Root directory scanned recursively (resolved relative to workspace root in Nx executor). |
| `skipUpToDate`   | `boolean`     | `false`      | Skip regenerating outputs whose mtime is `>=` the source file mtime (per variant).       |
| `dryRun`         | `boolean`     | `false`      | Compute outputs and byte savings without writing files to disk.                          |
| `followSymlinks` | `boolean`     | `false`      | Follow symlinks while scanning (with `realpath` cycle detection & broken-link warnings). |
| `signal`         | `AbortSignal` | `undefined`  | Cooperative cancellation signal (programmatic API / JS config).                          |
| `verbose`        | `boolean`     | `false`      | Nx executor only (`CompressExecutorOptions`): log per-file original and output sizes.    |

### 🔍 Option details & subtle behaviors

#### `extensions` & fail-closed validation

Always include the leading dot (e.g. `".js"`, not `"js"`). All options are validated upfront: missing leading dots, non-boolean toggles, negative `threshold`, non-positive/non-integer `concurrency`, invalid `skipFilesPattern` / `filter`, unknown CLI config keys, or a missing/non-directory `directory` path fail fast with a `TypeError`, `RangeError`, or `Error`.

Matching uses `path.extname(filePath).toLowerCase()` consistently across all modes, so extensionless files (such as `LICENSE`) are skipped and uppercase extensions (such as `.JS`) match `.js`:

```json
{
  "extensions": [".js", ".css", ".html"]
}
```

#### `gzip` & `gzipOptions`

Forwards directly to [`zlib.gzip`](https://nodejs.org/api/zlib.html#class-options) (`level`, `strategy`, `chunkSize`, etc.). Set `"gzip": false` if your CDN handles Gzip on the fly and you only want pre-compressed Brotli.

#### `brotli` & `brotliOptions`

- Only `brotliOptions.params` is read; other top-level `zlib.BrotliOptions` properties are ignored.
- Keys accept `"BROTLI_PARAM_QUALITY"`, `"BROTLI_PARAM_MODE"`, or raw numeric parameter IDs (unknown keys trigger `console.warn` and are ignored).
- Custom `brotliOptions.params` are **merged onto the defaults** (`BROTLI_PARAM_QUALITY: 11`, `BROTLI_PARAM_MODE: 1`), so overriding only `BROTLI_PARAM_QUALITY` preserves text mode automatically.

```json
{
  "brotliOptions": {
    "params": {
      "BROTLI_PARAM_QUALITY": 9
    }
  }
}
```

> ⏱️ Quality `11` produces the smallest files but takes longer on large bundles. Measure build times and lower quality (e.g. `6` to `9`) if build speed matters more than the last 1% to 2% of size.

#### `zstd` & `zstdOptions`

Zstandard is opt-in. Set `"zstd": true` for the default level (`19`), or provide `zstdOptions.params` (which implies `zstd: true`; explicit `"zstd": false` always wins):

```json
{
  "zstd": true,
  "zstdOptions": {
    "params": {
      "ZSTD_c_compressionLevel": 22,
      "ZSTD_c_checksumFlag": 0
    }
  }
}
```

Any `ZSTD_c_*` key from [Node's Zstd constants](https://nodejs.org/api/zlib.html#zstd-constants) or numeric parameter ID is accepted; unknown keys warn via `console.warn` and are ignored. You can check runtime support programmatically with `isZstdSupported()`.

On Node.js runtimes without `zlib.zstdCompress` (older than `22.15` / `24`), the compressor logs a warning and skips `.zst` output instead of failing the build.

> ⚠️ **Check your web server before enabling `zstd`.**
> Mainline nginx has no `zstd_static` equivalent to `gzip_static` and `brotli_static`. Although current Chromium and Firefox support `Content-Encoding: zstd`, serving pre-compressed `.zst` files on nginx requires manual `try_files` rules plus an explicit `Content-Encoding: zstd` header, or a server with native support such as Caddy or Envoy. Keep Gzip and Brotli enabled as your portable baseline.

#### `threshold` & `skipIfLarger`

- `threshold` (default `0`) skips text compression for files smaller than the given byte count (for example `1024`). It does not skip image conversion.
- `skipIfLarger` (default `false`) omits any individual `.gz`, `.br`, `.zst`, `.avif`, or `.webp` output whose byte length is `>=` the original file size.

#### `skipFilesPattern` & `filter`

Both are evaluated against each file's POSIX-normalized path (forward slashes `/`). Files excluded by either rule are left completely untouched (no `.gz`, `.br`, `.zst`, `.avif`, or `.webp` variants are generated):

- **Directory / CLI / Nx executor mode:** matched against the path relative to `directory` (for example `assets/env-config.js`).
- **Plugin mode:** matched against the normalized esbuild output path (`result.outputFiles[i].path` or `metafile.outputs` key).
- `skipFilesPattern` accepts either a `string` or a `RegExp` (stateful `g`/`y` flags are stripped automatically so concurrent workers never race on `lastIndex`). Remember to double-escape backslashes inside JSON strings:

```json
{
  "skipFilesPattern": "env-config.*\\.js$"
}
```

- `filter` accepts a `(normalizedPath: string) => boolean` function in JS/TS code or `.cjs`/`.mjs`/`.js` configs; returning `false` skips the file.

#### Incremental runs, dry-run, symlinks & cancellation

- **`skipUpToDate`:** Checks each target output file (`.gz`, `.br`, `.zst`, `.avif`, `.webp`) individually against the source file's mtime (`output.mtimeMs >= source.mtimeMs`). Fresh outputs are skipped and counted in `result.stats.upToDateOutputs`, while missing or stale variants are regenerated.
- **`dryRun`:** Runs compression/conversion in memory to calculate exact `entries` and `stats` (`totalOriginalBytes`, `totalOutputBytes`, `savedBytes`) without writing any files to disk.
- **`followSymlinks`:** Disabled by default for safety. When enabled, resolves directory targets via `fs.realpath` to prevent infinite symlink loops and logs a warning while skipping broken symlinks.
- **`signal`:** Accepts a standard `AbortSignal` to cancel long-running directory scans or worker batches cleanly.

#### `imageExtensions` & `imageFormats`

Image conversion is **opt-in** in all modes. Providing `imageFormats.avif` and/or `imageFormats.webp` converts matching files using Sharp and writes `<name>.avif` and/or `<name>.webp` beside the original (for example `logo.png` -> `logo.avif` and `logo.webp`). If `imageFormats` is omitted, images are untouched.

---

## 🔄 Upgrading to v3.0.0

See [CHANGELOG.md](https://github.com/AdaskoTheBeAsT/esbuild-compressor/blob/main/CHANGELOG.md) for the full release notes. Key breaking/behavioral changes from v2.x:

1. **Strict validation:** `extensions` and `imageExtensions` now require leading dots (`".js"`, not `"js"`), invalid option types/ranges throw `TypeError`/`RangeError`, unknown CLI config keys throw an error, and `compressDirectory()` verifies that `directory` exists and is a directory.
2. **Case-insensitive extension matching:** Both plugin and directory modes use `path.extname(filePath).toLowerCase()`.
3. **`brotliOptions.params` merges onto defaults:** Overriding `BROTLI_PARAM_QUALITY` keeps `BROTLI_PARAM_MODE: 1` unless explicitly overridden.
4. **`compressionPlugin()` supports default `write: true`:** Automatically enables `metafile` to compress emitted disk outputs and skips compression if esbuild reports build errors.
5. **`skipIfLarger` covers images:** Also skips `.avif` / `.webp` outputs that are not smaller than the source image.
6. **`DirectoryCompressionResult` expanded:** Still includes `compressedFiles` and `imageFiles`, plus `skippedFiles`, `entries`, and `stats`.

---

## 🤖 AI Agent Support & Reusable Skill

This repository ships a ready-to-use **Agent Skill** at [`skills/esbuild-compressor/SKILL.md`](https://github.com/AdaskoTheBeAsT/esbuild-compressor/blob/main/skills/esbuild-compressor/SKILL.md) following the open [Agent Skills](https://agentskills.io) format (compatible with **Factory Droid**, **Claude Code**, **OpenAI Codex**, **Cursor**, and other skill-aware coding agents).

### 📥 Install the skill in your project

Using the Agent Skills CLI:

```bash
npx skills add AdaskoTheBeAsT/esbuild-compressor
```

Or copy [`skills/esbuild-compressor/SKILL.md`](https://github.com/AdaskoTheBeAsT/esbuild-compressor/blob/main/skills/esbuild-compressor/SKILL.md) into your agent's project skills folder:

- **Cross-agent standard:** `.agents/skills/esbuild-compressor/SKILL.md`
- **Factory Droid:** `.factory/skills/esbuild-compressor/SKILL.md`
- **Claude Code:** `.claude/skills/esbuild-compressor/SKILL.md`

### 🧭 Quick reference for AI agents

If you are an AI coding agent integrating `@adaskothebeast/esbuild-compressor` directly from this README:

- **Package:** `@adaskothebeast/esbuild-compressor` (devDependency)
- **Nx Executor:** `@adaskothebeast/esbuild-compressor:compress` (options match `DirectoryCompressionOptions` + `verbose`)
- **CLI binary:** `esbuild-compressor` (auto-discovers `esbuild-compressor.config.{cjs,mjs,js,json}`), `--config <path>`, or `--directory <dir> [flags]`
- **Exports:** default `compressionPlugin`, named `compressDirectory`, `compressExecutor`, `isZstdSupported`, `defaultZstdCompressionLevel`, `resolveCompressionConfig`, plus types `CompressionPluginOptions`, `DirectoryCompressionOptions`, `DirectoryCompressionResult`, `CompressionFileEntry`, `CompressionStats`, `CompressExecutorOptions`, `FileFilter`, `ImageFormatOptions`, `ZstdCompressionOptions`
- **Choose the right mode:**
  1. Angular `@nx/angular:application` in Nx -> use the native **`@adaskothebeast/esbuild-compressor:compress`** executor with `"dependsOn": ["build"]`, `"cache": true`, and `"outputs"`. If wrapping `application-build` + `compress` in `nx:run-commands`, **always set `"parallel": false`**. Remove any esbuild plugin entry from the Angular target.
  2. Non-Nx multi-stage / static site -> use the **CLI** (auto-discovered `esbuild-compressor.config.{cjs,mjs,js,json}`, `--config ...`, or `--directory ...`) or **`compressDirectory()`**.
  3. Standalone `esbuild.build()` -> pass `compressionPlugin()` directly; it works automatically with both default `write: true` (via `metafile`) and `write: false` (in-memory `outputFiles`).
  4. Nx `@nx/angular:browser-esbuild` -> register `node_modules/@adaskothebeast/esbuild-compressor/src/lib/esbuild-compressor.js` in `options.plugins`.
- **Non-obvious invariants:**
  - Validation is fail-closed: `extensions` and `imageExtensions` **must** include leading dots (`".js"`, `".png"`), and unknown CLI config keys throw an error.
  - Image conversion runs **only** when `imageFormats` defines `avif` and/or `webp`.
  - Custom `brotliOptions.params` merges onto defaults (`BROTLI_PARAM_QUALITY: 11`, `BROTLI_PARAM_MODE: 1`).
  - `threshold` (bytes) and `skipIfLarger` (applies to text AND AVIF/WebP images) default to `0` and `false`; recommend `threshold: 1024, skipIfLarger: true` for production web apps.
  - `zstd` is opt-in, needs Node `22.15+` / `24+`, and should not be enabled blindly for mainline nginx.
- **Verify after setup:** Run the build/compress command (or `--dry-run --verbose` / `--json` to inspect savings), confirm `.gz` / `.br` (and configured `.zst` / `.avif` / `.webp`) exist beside output files, and confirm files matching `skipFilesPattern` / `filter` have no compressed siblings.

---

## 🛠️ Contributing & Local Development

This repository uses **Yarn 4.19.0** and **Nx**.

```bash
yarn install
```

### 📋 Common commands

Run from the repository root:

| Task                 | Command                                                                            |
| -------------------- | ---------------------------------------------------------------------------------- |
| 🏗️ Build the library | `yarn nx build esbuild-compressor`                                                 |
| 🧪 Run unit tests    | `yarn nx test esbuild-compressor --ci --coverage`                                  |
| 🧹 Lint the library  | `yarn nx lint esbuild-compressor`                                                  |
| 🔎 Typecheck tests   | `yarn tsc -p libs/esbuild-compressor/tsconfig.spec.json --noEmit`                  |
| 🎨 Format files      | `yarn prettier --write README.md CHANGELOG.md libs/esbuild-compressor/src/**/*.ts` |

### 🗂️ Project layout

```text
├── .github/workflows/
│   ├── ci.yml                         # Build, test, typecheck, lint, SonarCloud
│   └── publish.yml                    # Tag-triggered npm trusted publishing
├── CHANGELOG.md
├── README.md
├── sonar-project.properties
├── skills/
│   └── esbuild-compressor/
│       └── SKILL.md                   # Reusable Agent Skill
├── tools/scripts/
│   ├── release-package.mjs            # Idempotent npm publish + verification
│   └── release-package.test.mjs
└── libs/
    └── esbuild-compressor/
        ├── executors.json             # Nx executor registry
        ├── src/
        │   ├── cli.ts                 # Post-build directory CLI
        │   ├── index.ts               # Public library exports
        │   ├── executors/
        │   │   └── compress/
        │   │       ├── executor.ts    # @adaskothebeast/esbuild-compressor:compress
        │   │       └── schema.json
        │   └── lib/
        │       ├── compression-core.ts
        │       ├── directory-compressor.ts
        │       ├── esbuild-compressor.ts
        │       ├── zstd-compressor.ts
        │       └── esbuild-compressor.spec.ts
        ├── jest.config.ts
        ├── package.json
        ├── project.json               # Nx build target
        └── tsconfig.*.json
```

### ✅ Contribution expectations

- Keep changes focused and update or add unit tests in `libs/esbuild-compressor/src/lib/esbuild-compressor.spec.ts`.
- Run build, lint, typecheck, tests, and Prettier before opening a pull request.
- Do not commit generated build output (`dist/`), coverage reports (`coverage/`), or compressed test artifacts.

---

## 📄 License

MIT. See [LICENSE](LICENSE).
