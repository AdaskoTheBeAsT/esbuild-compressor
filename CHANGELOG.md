# Changelog

All notable changes to `@adaskothebeast/esbuild-compressor` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [3.0.0] - 2026-12-12

### Breaking Changes

- **Fail-closed option and configuration validation:**
  - `extensions` and `imageExtensions` now throw a `TypeError` if the value is not an array or if any entry is not a string starting with `.` (for example `"js"` instead of `".js"`).
  - Invalid option types or ranges (`gzip`, `brotli`, `zstd`, `skipIfLarger`, `skipUpToDate`, `dryRun`, `followSymlinks`, `skipFilesPattern`, `filter`, `threshold`, `concurrency`, and `directory`) now throw `TypeError` or `RangeError` immediately.
  - CLI configuration files now reject non-object exports (`TypeError`) and unknown option keys (`Error`) instead of silently ignoring typos.
  - `compressDirectory()` now validates that `directory` exists and is a directory before scanning, throwing a descriptive error with `cause`.
- **Consistent case-insensitive extension matching:** Both `compressionPlugin()` and `compressDirectory()` now match extensions via `path.extname(filePath).toLowerCase()`. Uppercase extensions (such as `.JS` or `.PNG`) now match lowercase entries, while extensionless files (such as `LICENSE`) are skipped.
- **Brotli `params` now merge onto defaults:** Providing custom `brotliOptions.params` (such as `{ BROTLI_PARAM_QUALITY: 9 }`) now merges onto `{ BROTLI_PARAM_QUALITY: 11, BROTLI_PARAM_MODE: 1 }` instead of replacing the entire defaults object.
- **`compressionPlugin()` handles default `write: true` builds automatically:** When esbuild `write` is not `false`, the plugin now sets `build.initialOptions.metafile = true` and writes compressed/image variants beside emitted files on disk. Builds that report `result.errors.length > 0` now skip compression instead of processing partial outputs.
- **`skipIfLarger` applies to image conversion too:** When `skipIfLarger: true` is set, `.avif` and `.webp` variants whose byte length is `>=` the original image are also omitted.

### Added

- **Native Nx executor (`@adaskothebeast/esbuild-compressor:compress`):**
  - Added `executors.json`, `compressExecutor`, and JSON Schema validation (`src/executors/compress/schema.json`) for Angular `@nx/angular:application` and Nx workspaces, including `verbose`, `skipUpToDate`, `dryRun`, and `followSymlinks`.
- **Upgraded post-build CLI (`esbuild-compressor`):**
  - Added direct CLI flags (`--directory`, `--extensions`, `--skip` / `--skip-files-pattern`, `--gzip` / `--no-gzip`, `--brotli` / `--no-brotli`, `--zstd` / `--no-zstd`, `--threshold`, `--skip-if-larger`, `--skip-up-to-date`, `--dry-run`, `--follow-symlinks`, `--concurrency`, `--image-extensions`, `--avif-quality`, `--webp-quality`, `--help`) that work standalone or as overrides on top of `--config`.
  - Added config auto-discovery (`esbuild-compressor.config.{cjs,mjs,js,json}` in the current working directory when neither `--config` nor `--directory` is passed).
  - Added native ESM `.mjs` and `"type": "module"` `.js` config loading alongside `.cjs` and `.json` (ignoring optional `$schema` keys in JSON configs).
  - Added `--verbose` (per-file byte sizes and savings percentage), `-q` / `--quiet` (silent success), and `--json` (structured JSON report) output modes.
- **Programmatic API (`compressDirectory`) & shared compression core:**
  - Added bounded parallel processing (`concurrency`, defaulting to `os.availableParallelism()`) while preserving deterministic output ordering.
  - Added `threshold` (minimum file size in bytes before text compression) and `skipIfLarger` (omit outputs `>=` original file size).
  - Added `skipUpToDate` for mtime-based incremental runs (per-variant checks for `.gz`, `.br`, `.zst`, `.avif`, `.webp`).
  - Added `dryRun` to simulate runs and compute savings without writing to disk.
  - Added `followSymlinks` opt-in directory traversal with `realpath` cycle detection and broken symlink warnings.
  - Added cooperative cancellation via `signal?: AbortSignal`.
  - Extended `skipFilesPattern` to accept `string | RegExp` (stripping stateful `g`/`y` flags automatically) and added programmatic `filter?: (normalizedPath: string) => boolean`.
  - Enriched `DirectoryCompressionResult` with `skippedFiles`, `entries` (`sourcePath`, `outputPath`, `kind`, `originalBytes`, `outputBytes`), and `stats` (`scannedFiles`, `skippedFiles`, `upToDateOutputs`, `totalOriginalBytes`, `totalOutputBytes`, `savedBytes`).
- **esbuild plugin image conversion:** Added `imageExtensions` and `imageFormats` (`.avif` / `.webp`) support directly inside `compressionPlugin()` in both `write: true` disk mode and `write: false` in-memory mode.
- **Reusable AI Agent Skill:** Added `skills/esbuild-compressor/SKILL.md` following the Agent Skills format.
- **CI/CD & code quality:** Added GitHub Actions CI (`ci.yml`), tag-triggered npm Trusted Publishing (`publish.yml` + `tools/scripts/release-package.mjs`), Jest LCOV coverage, ESLint JSON reporting, and SonarCloud configuration (`sonar-project.properties`).

### Changed

- Extracted shared configuration, validation, compression, image conversion, and bounded concurrency logic into `src/lib/compression-core.ts` and exported helper utilities and types from `@adaskothebeast/esbuild-compressor`.
- Updated `libs/esbuild-compressor/package.json` with complete npm package metadata (`description`, `license`, `author`, `repository`, `bugs`, `homepage`, `publishConfig`, and `executors`).

## [2.1.0] - 2026-07-25

### Added

- Added optional Zstandard (`.zst`) compression using Node.js built-in `zlib.zstdCompress` (`zstd`, `zstdOptions`, `isZstdSupported()`, `defaultZstdCompressionLevel`).
- Added graceful warning and skip behavior when running on Node.js versions without `zlib.zstdCompress`.

## [2.0.0] - 2026-07-24

### Added

- Added post-build directory compressor (`compressDirectory`) for multi-stage builds (such as Angular `@nx/angular:application`).
- Added `esbuild-compressor` CLI binary supporting `--config`.
- Added optional `.avif` and `.webp` image conversion via `sharp` (`imageExtensions`, `imageFormats`).

### Fixed

- Fixed JavaScript file compression behavior in `compressionPlugin`.

## [1.0.1] - 2026-07-24

### Changed

- Updated `esbuild` peer dependency range to `^0.28.1`.

## [1.0.0] - 2026-07-24

### Added

- Initial release of `@adaskothebeast/esbuild-compressor` with `compressionPlugin()` for Gzip (`.gz`) and Brotli (`.br`) pre-compression of esbuild output files.

[3.0.0]: https://github.com/AdaskoTheBeAsT/esbuild-compressor/compare/v2.1.0...v3.0.0
[2.1.0]: https://github.com/AdaskoTheBeAsT/esbuild-compressor/compare/v2.0.0...v2.1.0
[2.0.0]: https://github.com/AdaskoTheBeAsT/esbuild-compressor/compare/v1.0.1...v2.0.0
[1.0.1]: https://github.com/AdaskoTheBeAsT/esbuild-compressor/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/AdaskoTheBeAsT/esbuild-compressor/releases/tag/v1.0.0
