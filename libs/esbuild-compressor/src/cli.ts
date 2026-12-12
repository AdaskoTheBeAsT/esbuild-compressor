#!/usr/bin/env node

import { existsSync, promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

import type {
  DirectoryCompressionOptions,
  DirectoryCompressionResult,
} from './lib/directory-compressor';
import { compressDirectory } from './lib/directory-compressor';

export const DEFAULT_CONFIG_FILENAMES: readonly string[] = [
  'esbuild-compressor.config.cjs',
  'esbuild-compressor.config.mjs',
  'esbuild-compressor.config.js',
  'esbuild-compressor.config.json',
];

const ALLOWED_CONFIG_KEYS = new Set<string>([
  '$schema',
  'directory',
  'extensions',
  'gzip',
  'gzipOptions',
  'brotli',
  'brotliOptions',
  'zstd',
  'zstdOptions',
  'skipFilesPattern',
  'filter',
  'threshold',
  'skipIfLarger',
  'concurrency',
  'imageExtensions',
  'imageFormats',
  'skipUpToDate',
  'dryRun',
  'followSymlinks',
  'signal',
]);

export const CLI_USAGE = [
  'Usage: esbuild-compressor [--config <path>] [options]',
  '   or: esbuild-compressor --directory <dir> [options]',
  '',
  'If neither --config nor --directory is provided, auto-discovers:',
  '  esbuild-compressor.config.{cjs,mjs,js,json} in the current directory.',
  '',
  'Options:',
  '  -c, --config <path>              Path to a .cjs/.mjs/.js/.json config file',
  '  -d, --directory <dir>            Target directory to compress recursively',
  '      --extensions <list>          Comma-separated extensions (e.g. .js,.css,.html)',
  '      --skip, --skip-files-pattern <regex>',
  '                                   Regex pattern for relative paths to skip',
  '      --gzip / --no-gzip           Enable or disable .gz output (default: enabled)',
  '      --brotli / --no-brotli       Enable or disable .br output (default: enabled)',
  '      --zstd / --no-zstd           Enable or disable .zst output (default: disabled)',
  '      --threshold <bytes>          Minimum file size in bytes to compress',
  '      --skip-if-larger             Skip outputs >= original file size',
  '      --skip-up-to-date            Skip outputs newer than or equal to source mtime',
  '      --dry-run                    Simulate compression without writing files',
  '      --follow-symlinks            Follow symlinks with cycle protection',
  '      --concurrency <n>            Max files processed concurrently',
  '      --image-extensions <list>    Comma-separated image extensions (e.g. .png,.jpg)',
  '      --avif-quality <1-100>       Enable AVIF conversion with given quality',
  '      --webp-quality <1-100>       Enable WebP conversion with given quality',
  '      --verbose                    Print per-file sizes and byte savings',
  '  -q, --quiet                      Suppress stdout summary on success',
  '      --json                       Output structured JSON summary',
  '  -h, --help                       Show this help message',
].join('\n');

export type CliOutputMode = 'default' | 'verbose' | 'quiet' | 'json';

export type ParsedCliArgs = {
  configPath?: string;
  help: boolean;
  outputMode: CliOutputMode;
  overrides: Partial<DirectoryCompressionOptions>;
};

export type RunCliDependencies = {
  cwd?: string;
  log?: (message: string) => void;
  importModule?: (specifier: string) => Promise<Record<string, unknown>>;
};

const loadCommonJsModule = createRequire(__filename);

// Keep native ESM import() intact when TypeScript compiles this file to CommonJS.
const dynamicImport = new Function(
  'specifier',
  'return import(specifier);',
) as (specifier: string) => Promise<Record<string, unknown>>;

function requireFlagValue(args: string[], index: number, flag: string): string {
  const value = args[index + 1];
  if (!value || value.startsWith('-')) {
    throw new Error(`Missing value for ${flag}.\n${CLI_USAGE}`);
  }
  return value;
}

function parseNumberFlag(rawValue: string, flag: string): number {
  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed)) {
    throw new TypeError(`Invalid numeric value for ${flag}: ${rawValue}`);
  }
  return parsed;
}

function resolveOutputMode(flags: {
  json: boolean;
  quiet: boolean;
  verbose: boolean;
}): CliOutputMode {
  if (flags.quiet && (flags.verbose || flags.json)) {
    throw new Error('Cannot combine --quiet with --verbose or --json.');
  }

  if (flags.verbose && flags.json) {
    throw new Error('Cannot combine --verbose with --json.');
  }

  if (flags.json) {
    return 'json';
  }
  if (flags.quiet) {
    return 'quiet';
  }
  if (flags.verbose) {
    return 'verbose';
  }
  return 'default';
}

function parseListFlag(rawValue: string): string[] {
  return rawValue
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

export function parseCliArgs(args: string[]): ParsedCliArgs {
  let configPath: string | undefined;
  let help = false;
  let verbose = false;
  let quiet = false;
  let json = false;
  const overrides: Partial<DirectoryCompressionOptions> = {};

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    switch (arg) {
      case '-h':
      case '--help':
        help = true;
        break;
      case '-c':
      case '--config':
        configPath = requireFlagValue(args, i, arg);
        i++;
        break;
      case '-d':
      case '--directory':
        overrides.directory = requireFlagValue(args, i, arg);
        i++;
        break;
      case '--extensions':
        overrides.extensions = parseListFlag(requireFlagValue(args, i, arg));
        i++;
        break;
      case '--skip':
      case '--skip-files-pattern':
        overrides.skipFilesPattern = requireFlagValue(args, i, arg);
        i++;
        break;
      case '--gzip':
        overrides.gzip = true;
        break;
      case '--no-gzip':
        overrides.gzip = false;
        break;
      case '--brotli':
        overrides.brotli = true;
        break;
      case '--no-brotli':
        overrides.brotli = false;
        break;
      case '--zstd':
        overrides.zstd = true;
        break;
      case '--no-zstd':
        overrides.zstd = false;
        break;
      case '--threshold':
        overrides.threshold = parseNumberFlag(
          requireFlagValue(args, i, arg),
          arg,
        );
        i++;
        break;
      case '--skip-if-larger':
        overrides.skipIfLarger = true;
        break;
      case '--skip-up-to-date':
        overrides.skipUpToDate = true;
        break;
      case '--dry-run':
        overrides.dryRun = true;
        break;
      case '--follow-symlinks':
        overrides.followSymlinks = true;
        break;
      case '--concurrency':
        overrides.concurrency = parseNumberFlag(
          requireFlagValue(args, i, arg),
          arg,
        );
        i++;
        break;
      case '--image-extensions':
        overrides.imageExtensions = parseListFlag(
          requireFlagValue(args, i, arg),
        );
        i++;
        break;
      case '--avif-quality':
        overrides.imageFormats = {
          ...overrides.imageFormats,
          avif: {
            quality: parseNumberFlag(requireFlagValue(args, i, arg), arg),
          },
        };
        i++;
        break;
      case '--webp-quality':
        overrides.imageFormats = {
          ...overrides.imageFormats,
          webp: {
            quality: parseNumberFlag(requireFlagValue(args, i, arg), arg),
          },
        };
        i++;
        break;
      case '--verbose':
        verbose = true;
        break;
      case '-q':
      case '--quiet':
        quiet = true;
        break;
      case '--json':
        json = true;
        break;
      default:
        throw new Error(`Unknown argument: ${arg}\n${CLI_USAGE}`);
    }
  }

  const outputMode = resolveOutputMode({ json, quiet, verbose });

  return { configPath, help, outputMode, overrides };
}

export function findDefaultConfigFile(cwd: string): string | undefined {
  for (const filename of DEFAULT_CONFIG_FILENAMES) {
    const candidate = path.join(cwd, filename);
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

export function validateConfigObject(
  rawConfig: unknown,
  sourceLabel: string,
): Partial<DirectoryCompressionOptions> {
  if (
    rawConfig === null ||
    typeof rawConfig !== 'object' ||
    Array.isArray(rawConfig)
  ) {
    throw new TypeError(
      `Invalid configuration in ${sourceLabel}: expected a plain object.`,
    );
  }

  const record = rawConfig as Record<string, unknown>;
  const unknownKeys = Object.keys(record).filter(
    (key) => !ALLOWED_CONFIG_KEYS.has(key),
  );
  if (unknownKeys.length > 0) {
    throw new Error(
      `Unknown configuration option(s) in ${sourceLabel}: ${unknownKeys.join(', ')}.`,
    );
  }

  const sanitized: Record<string, unknown> = { ...record };
  delete sanitized['$schema'];
  return sanitized as Partial<DirectoryCompressionOptions>;
}

export async function loadConfigFile(
  configPath: string,
  cwd: string = process.cwd(),
  importModule: (
    specifier: string,
  ) => Promise<Record<string, unknown>> = dynamicImport,
): Promise<Partial<DirectoryCompressionOptions>> {
  const absoluteConfigPath = path.resolve(cwd, configPath);

  if (!existsSync(absoluteConfigPath)) {
    throw new Error(`Configuration file not found: ${absoluteConfigPath}`);
  }

  const extension = path.extname(absoluteConfigPath).toLowerCase();
  let loaded: unknown;

  if (extension === '.json') {
    const rawText = await fs.readFile(absoluteConfigPath, 'utf8');
    loaded = JSON.parse(rawText);
  } else if (extension === '.mjs') {
    const mod = await importModule(pathToFileURL(absoluteConfigPath).href);
    loaded = mod.default ?? mod;
  } else {
    try {
      const mod = loadCommonJsModule(absoluteConfigPath) as Record<
        string,
        unknown
      >;
      loaded = mod.default ?? mod;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'ERR_REQUIRE_ESM' || code === 'ERR_REQUIRE_ASYNC_MODULE') {
        const mod = await importModule(pathToFileURL(absoluteConfigPath).href);
        loaded = mod.default ?? mod;
      } else {
        throw error;
      }
    }
  }

  return validateConfigObject(loaded, absoluteConfigPath);
}

function formatSavingsPercent(
  originalBytes: number,
  outputBytes: number,
): string {
  if (originalBytes <= 0) {
    return '0.0%';
  }
  const pct = ((originalBytes - outputBytes) / originalBytes) * 100;
  return `${pct.toFixed(1)}%`;
}

function emitCliOutput(
  result: DirectoryCompressionResult,
  outputMode: CliOutputMode,
  dryRun: boolean,
  directory: string,
  log: (message: string) => void,
): void {
  if (outputMode === 'quiet') {
    return;
  }

  if (outputMode === 'json') {
    log(JSON.stringify({ dryRun, ...result }, null, 2));
    return;
  }

  const prefix = dryRun ? '[dry-run] Would generate' : 'Generated';
  const summary = `${prefix} ${result.compressedFiles.length} compressed and ${result.imageFiles.length} image files.`;

  if (outputMode === 'verbose') {
    const resolvedDir = path.resolve(directory);
    for (const entry of result.entries) {
      const rel = path
        .relative(resolvedDir, entry.outputPath)
        .split(path.sep)
        .join('/');
      const savedPct = formatSavingsPercent(
        entry.originalBytes,
        entry.outputBytes,
      );
      log(
        `  ${dryRun ? '[dry-run] ' : ''}${rel} (${entry.originalBytes} B -> ${entry.outputBytes} B, saved ${savedPct})`,
      );
    }

    const totalPct = formatSavingsPercent(
      result.stats.totalOriginalBytes,
      result.stats.totalOutputBytes,
    );
    log(
      `Summary: scanned ${result.stats.scannedFiles} file(s), skipped ${result.stats.skippedFiles}, up-to-date outputs ${result.stats.upToDateOutputs}, saved ${result.stats.savedBytes} B (${totalPct}).`,
    );
  }

  log(summary);
}

export async function runCli(
  args: string[],
  logOrDeps: ((message: string) => void) | RunCliDependencies = console.log,
): Promise<DirectoryCompressionResult | undefined> {
  const deps: RunCliDependencies =
    typeof logOrDeps === 'function' ? { log: logOrDeps } : logOrDeps;
  const cwd = deps.cwd ?? process.cwd();
  const log = deps.log ?? console.log;

  const parsed = parseCliArgs(args);

  if (parsed.help) {
    log(CLI_USAGE);
    return undefined;
  }

  const effectiveConfigPath =
    parsed.configPath ??
    (parsed.overrides.directory ? undefined : findDefaultConfigFile(cwd));

  const fileOptions = effectiveConfigPath
    ? await loadConfigFile(effectiveConfigPath, cwd, deps.importModule)
    : {};

  const mergedImageFormats =
    fileOptions.imageFormats || parsed.overrides.imageFormats
      ? {
          ...fileOptions.imageFormats,
          ...parsed.overrides.imageFormats,
        }
      : undefined;

  const options: Partial<DirectoryCompressionOptions> = {
    ...fileOptions,
    ...parsed.overrides,
    ...(mergedImageFormats ? { imageFormats: mergedImageFormats } : {}),
  };

  if (!options.directory) {
    throw new Error(CLI_USAGE);
  }

  const resolvedDirectory = path.resolve(cwd, options.directory);
  const finalOptions: DirectoryCompressionOptions = {
    ...(options as DirectoryCompressionOptions),
    directory: resolvedDirectory,
  };

  const result = await compressDirectory(finalOptions);

  emitCliOutput(
    result,
    parsed.outputMode,
    Boolean(finalOptions.dryRun),
    resolvedDirectory,
    log,
  );

  return result;
}

if (require.main === module) {
  void runCli(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
