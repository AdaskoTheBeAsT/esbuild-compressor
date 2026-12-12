import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import * as zlib from 'node:zlib';

import type { AvifOptions, WebpOptions } from 'sharp';
import sharp from 'sharp';

import type { ZstdCompressionOptions } from './zstd-compressor';
import { compressZstd, resolveZstdOptions } from './zstd-compressor';

const gzipAsync = promisify(zlib.gzip);
const brotliCompressAsync = promisify(zlib.brotliCompress);

export const defaultCompressibleExtensions: readonly string[] = [
  '.js',
  '.mjs',
  '.cjs',
  '.css',
  '.html',
  '.svg',
  '.txt',
  '.json',
];

export const defaultImageExtensions: readonly string[] = [
  '.png',
  '.jpg',
  '.jpeg',
];

export const defaultGzipOptions: zlib.ZlibOptions = {
  level: zlib.constants.Z_BEST_COMPRESSION,
};

export const defaultBrotliParams: Record<number, number> = {
  [zlib.constants.BROTLI_PARAM_QUALITY]: zlib.constants.BROTLI_MAX_QUALITY,
  [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
};

export type ImageFormatOptions = {
  avif?: AvifOptions;
  webp?: WebpOptions;
};

export type FileFilter = (normalizedPath: string) => boolean;

export type CompressionPluginOptions = {
  extensions?: string[];
  gzip?: boolean;
  gzipOptions?: zlib.ZlibOptions;
  brotli?: boolean;
  brotliOptions?: {
    params?: Record<string, number>;
  };
  zstd?: boolean;
  zstdOptions?: ZstdCompressionOptions;
  skipFilesPattern?: string | RegExp;
  filter?: FileFilter;
  threshold?: number;
  skipIfLarger?: boolean;
  concurrency?: number;
  imageExtensions?: string[];
  imageFormats?: ImageFormatOptions;
};

export type ResolvedCompressionConfig = {
  compressibleExtensions: Set<string>;
  imageExtensions: Set<string>;
  imageFormats?: ImageFormatOptions;
  skipFilesRegExp?: RegExp;
  filter?: FileFilter;
  gzipEnabled: boolean;
  gzipOptions: zlib.ZlibOptions;
  brotliEnabled: boolean;
  brotliOptions: zlib.BrotliOptions;
  zstdOptions?: zlib.ZstdOptions;
  threshold: number;
  skipIfLarger: boolean;
  concurrency: number;
};

export type CompressedVariant = {
  extension: '.gz' | '.br' | '.zst';
  contents: Buffer;
};

export type ConvertedImageVariant = {
  extension: '.avif' | '.webp';
  contents: Buffer;
};

export type AlgorithmSelection = {
  gzip?: boolean;
  brotli?: boolean;
  zstd?: boolean;
};

export type ConvertedImageFileEntry = {
  outputPath: string;
  originalBytes: number;
  outputBytes: number;
};

export function getDefaultConcurrency(): number {
  const parallelism =
    typeof os.availableParallelism === 'function'
      ? os.availableParallelism()
      : os.cpus().length;
  return Math.max(1, parallelism);
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) {
    return;
  }

  if (signal.reason !== undefined) {
    throw signal.reason;
  }

  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  throw error;
}

function assertOptionalBoolean(value: unknown, optionName: string): void {
  if (value !== undefined && typeof value !== 'boolean') {
    throw new TypeError(`${optionName} must be a boolean.`);
  }
}

function validateExtensions(
  value: unknown,
  optionName: string,
): readonly string[] {
  if (!Array.isArray(value)) {
    throw new TypeError(
      `${optionName} must be an array of file extensions starting with "." (e.g. [".js", ".css"]).`,
    );
  }

  for (const item of value) {
    if (typeof item !== 'string' || item.length < 2 || !item.startsWith('.')) {
      throw new TypeError(
        `${optionName} contains invalid extension ${JSON.stringify(item)}; each extension must start with "." (e.g. ".js").`,
      );
    }
  }

  return value;
}

function compileSkipPattern(pattern: unknown): RegExp | undefined {
  if (pattern === undefined) {
    return undefined;
  }

  if (pattern instanceof RegExp) {
    // Strip stateful global/sticky flags so concurrent workers never race on lastIndex.
    const flags = pattern.flags.replace(/[gy]/g, '');
    return new RegExp(pattern.source, flags);
  }

  if (typeof pattern === 'string') {
    return new RegExp(pattern);
  }

  throw new TypeError('skipFilesPattern must be a string or RegExp.');
}

export function normalizeBrotliParams(
  params: Record<string, number>,
): Record<number, number> {
  const keyMap: Record<string, number> = {
    BROTLI_PARAM_QUALITY: zlib.constants.BROTLI_PARAM_QUALITY,
    BROTLI_PARAM_MODE: zlib.constants.BROTLI_PARAM_MODE,
  };

  const normalized: Record<number, number> = {};
  for (const [key, value] of Object.entries(params)) {
    if (keyMap[key] !== undefined) {
      normalized[keyMap[key]] = value;
      continue;
    }

    const numericKey = Number(key);
    if (!Number.isNaN(numericKey)) {
      normalized[numericKey] = value;
    } else {
      console.warn(`Unknown Brotli parameter key: ${key}`);
    }
  }

  return normalized;
}

export function resolveCompressionConfig(
  options?: CompressionPluginOptions,
): ResolvedCompressionConfig {
  assertOptionalBoolean(options?.gzip, 'gzip');
  assertOptionalBoolean(options?.brotli, 'brotli');
  assertOptionalBoolean(options?.zstd, 'zstd');
  assertOptionalBoolean(options?.skipIfLarger, 'skipIfLarger');

  if (options?.filter !== undefined && typeof options.filter !== 'function') {
    throw new TypeError('filter must be a function.');
  }

  const rawExtensions =
    options?.extensions !== undefined
      ? validateExtensions(options.extensions, 'extensions')
      : defaultCompressibleExtensions;

  const rawImageExtensions =
    options?.imageExtensions !== undefined
      ? validateExtensions(options.imageExtensions, 'imageExtensions')
      : defaultImageExtensions;

  const threshold = options?.threshold ?? 0;
  if (
    typeof threshold !== 'number' ||
    !Number.isFinite(threshold) ||
    threshold < 0
  ) {
    throw new RangeError('threshold must be a non-negative number.');
  }

  const concurrency = options?.concurrency ?? getDefaultConcurrency();
  if (
    typeof concurrency !== 'number' ||
    !Number.isInteger(concurrency) ||
    concurrency < 1
  ) {
    throw new RangeError('concurrency must be a positive integer.');
  }

  const brotliOptions: zlib.BrotliOptions = options?.brotliOptions?.params
    ? {
        params: {
          ...defaultBrotliParams,
          ...normalizeBrotliParams(options.brotliOptions.params),
        },
      }
    : {
        params: { ...defaultBrotliParams },
      };

  return {
    compressibleExtensions: new Set(
      rawExtensions.map((ext) => ext.toLowerCase()),
    ),
    imageExtensions: new Set(
      rawImageExtensions.map((ext) => ext.toLowerCase()),
    ),
    imageFormats: options?.imageFormats,
    skipFilesRegExp: compileSkipPattern(options?.skipFilesPattern),
    filter: options?.filter,
    gzipEnabled: options?.gzip ?? true,
    gzipOptions: options?.gzipOptions ?? defaultGzipOptions,
    brotliEnabled: options?.brotli ?? true,
    brotliOptions,
    zstdOptions: resolveZstdOptions(options?.zstd, options?.zstdOptions),
    threshold,
    skipIfLarger: options?.skipIfLarger ?? false,
    concurrency,
  };
}

export function normalizeMatchPath(filePath: string): string {
  return filePath.split(path.sep).join('/');
}

export function shouldSkipFile(
  normalizedPath: string,
  config: ResolvedCompressionConfig,
): boolean {
  if (config.skipFilesRegExp?.test(normalizedPath)) {
    return true;
  }

  if (config.filter && !config.filter(normalizedPath)) {
    return true;
  }

  return false;
}

export function getNormalizedExtension(filePath: string): string {
  return path.extname(filePath).toLowerCase();
}

export function getImageBasePath(filePath: string): string {
  const extension = path.extname(filePath);
  return path.join(path.dirname(filePath), path.basename(filePath, extension));
}

type CompressionTask = {
  extension: CompressedVariant['extension'];
  run: () => Promise<Buffer>;
};

function collectCompressionTasks(
  contents: Uint8Array,
  config: ResolvedCompressionConfig,
  selection?: AlgorithmSelection,
): CompressionTask[] {
  const tasks: CompressionTask[] = [];

  if ((selection?.gzip ?? true) && config.gzipEnabled) {
    tasks.push({
      extension: '.gz',
      run: () => gzipAsync(contents, config.gzipOptions),
    });
  }

  if ((selection?.brotli ?? true) && config.brotliEnabled) {
    tasks.push({
      extension: '.br',
      run: () => brotliCompressAsync(contents, config.brotliOptions),
    });
  }

  if ((selection?.zstd ?? true) && config.zstdOptions) {
    const zstdOptions = config.zstdOptions;
    tasks.push({
      extension: '.zst',
      run: () => compressZstd(contents, zstdOptions),
    });
  }

  return tasks;
}

export async function compressBuffer(
  contents: Uint8Array,
  config: ResolvedCompressionConfig,
  selection?: AlgorithmSelection,
): Promise<CompressedVariant[]> {
  if (contents.byteLength < config.threshold) {
    return [];
  }

  const tasks = collectCompressionTasks(contents, config, selection);
  if (tasks.length === 0) {
    return [];
  }

  const buffers = await Promise.all(tasks.map((task) => task.run()));
  const variants: CompressedVariant[] = [];

  for (let i = 0; i < tasks.length; i++) {
    const compressed = buffers[i];
    if (!config.skipIfLarger || compressed.byteLength < contents.byteLength) {
      variants.push({ extension: tasks[i].extension, contents: compressed });
    }
  }

  return variants;
}

export async function convertImageBuffer(
  contents: Uint8Array,
  imageFormats: ImageFormatOptions,
  options?: { skipIfLarger?: boolean },
): Promise<ConvertedImageVariant[]> {
  const input = Buffer.from(contents);
  const [avif, webp] = await Promise.all([
    imageFormats.avif
      ? sharp(input).avif(imageFormats.avif).toBuffer()
      : undefined,
    imageFormats.webp
      ? sharp(input).webp(imageFormats.webp).toBuffer()
      : undefined,
  ]);

  const skipIfLarger = options?.skipIfLarger ?? false;
  const shouldEmit = (converted: Buffer): boolean =>
    !skipIfLarger || converted.byteLength < contents.byteLength;

  const variants: ConvertedImageVariant[] = [];
  if (avif && shouldEmit(avif)) {
    variants.push({ extension: '.avif', contents: avif });
  }
  if (webp && shouldEmit(webp)) {
    variants.push({ extension: '.webp', contents: webp });
  }
  return variants;
}

export async function convertImageFile(
  sourcePath: string,
  imageFormats: ImageFormatOptions,
  options?: {
    skipIfLarger?: boolean;
    dryRun?: boolean;
    originalBytes?: number;
  },
): Promise<ConvertedImageFileEntry[]> {
  const imageBasePath = getImageBasePath(sourcePath);
  const skipIfLarger = options?.skipIfLarger ?? false;
  const dryRun = options?.dryRun ?? false;
  const originalBytes =
    options?.originalBytes ?? (await fs.stat(sourcePath)).size;

  const tasks: Array<Promise<ConvertedImageFileEntry | undefined>> = [];

  if (imageFormats.avif) {
    const outputPath = `${imageBasePath}.avif`;
    const avifOptions = imageFormats.avif;
    tasks.push(
      sharp(sourcePath)
        .avif(avifOptions)
        .toBuffer()
        .then(async (buffer) => {
          if (skipIfLarger && buffer.byteLength >= originalBytes) {
            return undefined;
          }
          if (!dryRun) {
            await fs.writeFile(outputPath, buffer);
          }
          return {
            outputPath,
            originalBytes,
            outputBytes: buffer.byteLength,
          };
        }),
    );
  }

  if (imageFormats.webp) {
    const outputPath = `${imageBasePath}.webp`;
    const webpOptions = imageFormats.webp;
    tasks.push(
      sharp(sourcePath)
        .webp(webpOptions)
        .toBuffer()
        .then(async (buffer) => {
          if (skipIfLarger && buffer.byteLength >= originalBytes) {
            return undefined;
          }
          if (!dryRun) {
            await fs.writeFile(outputPath, buffer);
          }
          return {
            outputPath,
            originalBytes,
            outputBytes: buffer.byteLength,
          };
        }),
    );
  }

  const results = await Promise.all(tasks);
  return results.filter(
    (entry): entry is ConvertedImageFileEntry => entry !== undefined,
  );
}

async function runWorkerQueue<T, R>(
  items: readonly T[],
  results: R[],
  getNextIndex: () => number | undefined,
  worker: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<void> {
  throwIfAborted(signal);

  const currentIndex = getNextIndex();
  if (currentIndex === undefined) {
    return;
  }

  results[currentIndex] = await worker(items[currentIndex], currentIndex);
  return runWorkerQueue(items, results, getNextIndex, worker, signal);
}

export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  throwIfAborted(signal);

  if (items.length === 0) {
    return [];
  }

  const results = new Array<R>(items.length);
  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  let nextIndex = 0;
  const getNextIndex = (): number | undefined =>
    nextIndex < items.length ? nextIndex++ : undefined;

  await Promise.all(
    Array.from({ length: workerCount }, () =>
      runWorkerQueue(items, results, getNextIndex, worker, signal),
    ),
  );
  return results;
}
