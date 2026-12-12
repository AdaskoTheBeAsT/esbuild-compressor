import type { Dirent, Stats } from 'node:fs';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';

import type {
  AlgorithmSelection,
  CompressionPluginOptions,
  ImageFormatOptions,
  ResolvedCompressionConfig,
} from './compression-core';
import {
  compressBuffer,
  convertImageFile,
  getImageBasePath,
  getNormalizedExtension,
  mapWithConcurrency,
  normalizeMatchPath,
  resolveCompressionConfig,
  shouldSkipFile,
  throwIfAborted,
} from './compression-core';

export type DirectoryCompressionOptions = CompressionPluginOptions & {
  directory: string;
  skipUpToDate?: boolean;
  dryRun?: boolean;
  followSymlinks?: boolean;
  signal?: AbortSignal;
};

export type CompressionFileEntry = {
  sourcePath: string;
  outputPath: string;
  kind: 'compressed' | 'image';
  originalBytes: number;
  outputBytes: number;
};

export type CompressionStats = {
  scannedFiles: number;
  skippedFiles: number;
  upToDateOutputs: number;
  totalOriginalBytes: number;
  totalOutputBytes: number;
  savedBytes: number;
};

export type DirectoryCompressionResult = {
  compressedFiles: string[];
  imageFiles: string[];
  skippedFiles: string[];
  entries: CompressionFileEntry[];
  stats: CompressionStats;
};

type PerFileOutcome = {
  compressedFiles: string[];
  imageFiles: string[];
  skipped: boolean;
  upToDateOutputs: number;
  entries: CompressionFileEntry[];
};

type FileProcessingContext = {
  directory: string;
  config: ResolvedCompressionConfig;
  skipUpToDate: boolean;
  dryRun: boolean;
  signal?: AbortSignal;
};

type AlgorithmPlan = {
  selection: AlgorithmSelection;
  hasWork: boolean;
  upToDateOutputs: number;
};

type TextCompressionResult = {
  compressedFiles: string[];
  entries: CompressionFileEntry[];
  upToDateOutputs: number;
};

type ImageFormatPlan = {
  effectiveFormats: ImageFormatOptions;
  hasWork: boolean;
  upToDateOutputs: number;
};

type ImageConversionResult = {
  imageFiles: string[];
  entries: CompressionFileEntry[];
  upToDateOutputs: number;
};

function assertOptionalBoolean(value: unknown, optionName: string): void {
  if (value !== undefined && typeof value !== 'boolean') {
    throw new TypeError(`${optionName} must be a boolean.`);
  }
}

function validateDirectoryOptions(options: DirectoryCompressionOptions): void {
  if (
    typeof options.directory !== 'string' ||
    options.directory.trim().length === 0
  ) {
    throw new TypeError('directory must be a non-empty string.');
  }

  assertOptionalBoolean(options.skipUpToDate, 'skipUpToDate');
  assertOptionalBoolean(options.dryRun, 'dryRun');
  assertOptionalBoolean(options.followSymlinks, 'followSymlinks');
}

async function assertValidDirectory(directory: string): Promise<void> {
  let stat: Stats;
  try {
    stat = await fs.stat(directory);
  } catch (error) {
    const missingError = new Error(
      `Compression directory does not exist: ${directory}`,
    ) as Error & { cause?: unknown };
    missingError.cause = error;
    throw missingError;
  }

  if (!stat.isDirectory()) {
    throw new Error(`Compression path is not a directory: ${directory}`);
  }
}

async function isOutputUpToDate(
  outputPath: string,
  sourceMtimeMs: number,
): Promise<boolean> {
  try {
    const outputStat = await fs.stat(outputPath);
    return outputStat.isFile() && outputStat.mtimeMs >= sourceMtimeMs;
  } catch {
    return false;
  }
}

async function visitDirectory(
  directoryPath: string,
  followSymlinks: boolean,
  visited: Set<string>,
  signal?: AbortSignal,
): Promise<string[]> {
  if (followSymlinks) {
    const realPath = await fs.realpath(directoryPath);
    if (visited.has(realPath)) {
      return [];
    }
    visited.add(realPath);
  }

  return listFiles(directoryPath, followSymlinks, signal, visited);
}

async function collectSymlinkFiles(
  entryPath: string,
  visited: Set<string>,
  signal?: AbortSignal,
): Promise<string[]> {
  let targetStat: Stats;
  try {
    targetStat = await fs.stat(entryPath);
  } catch {
    console.warn(`Skipping broken symlink: ${entryPath}`);
    return [];
  }

  if (targetStat.isDirectory()) {
    return visitDirectory(entryPath, true, visited, signal);
  }

  if (targetStat.isFile()) {
    return [entryPath];
  }

  return [];
}

async function collectEntryFiles(
  directory: string,
  entry: Dirent,
  followSymlinks: boolean,
  visited: Set<string>,
  signal?: AbortSignal,
): Promise<string[]> {
  throwIfAborted(signal);
  const entryPath = path.join(directory, entry.name);

  if (entry.isDirectory()) {
    return visitDirectory(entryPath, followSymlinks, visited, signal);
  }

  if (entry.isFile()) {
    return [entryPath];
  }

  if (followSymlinks && entry.isSymbolicLink()) {
    return collectSymlinkFiles(entryPath, visited, signal);
  }

  return [];
}

async function listFiles(
  directory: string,
  followSymlinks: boolean,
  signal?: AbortSignal,
  visitedDirs?: Set<string>,
): Promise<string[]> {
  throwIfAborted(signal);

  const visited = visitedDirs ?? new Set<string>();
  if (followSymlinks && visited.size === 0) {
    visited.add(await fs.realpath(directory));
  }

  const entries = await fs.readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((entry) =>
      collectEntryFiles(directory, entry, followSymlinks, visited, signal),
    ),
  );

  return nested.flat();
}

function hasSelectedAlgorithm(selection: AlgorithmSelection): boolean {
  return Boolean(selection.gzip || selection.brotli || selection.zstd);
}

async function resolveNeededCompression(
  filePath: string,
  sourceStat: Stats | undefined,
  config: ResolvedCompressionConfig,
  skipUpToDate: boolean,
): Promise<AlgorithmPlan> {
  const selection: AlgorithmSelection = {
    gzip: config.gzipEnabled,
    brotli: config.brotliEnabled,
    zstd: Boolean(config.zstdOptions),
  };

  if (!skipUpToDate || !sourceStat) {
    return {
      selection,
      hasWork: hasSelectedAlgorithm(selection),
      upToDateOutputs: 0,
    };
  }

  const candidates: Array<{
    key: keyof AlgorithmSelection;
    extension: '.gz' | '.br' | '.zst';
  }> = [
    { key: 'gzip', extension: '.gz' },
    { key: 'brotli', extension: '.br' },
    { key: 'zstd', extension: '.zst' },
  ];

  const freshness = await Promise.all(
    candidates.map((item) =>
      selection[item.key]
        ? isOutputUpToDate(`${filePath}${item.extension}`, sourceStat.mtimeMs)
        : Promise.resolve(false),
    ),
  );

  let upToDateOutputs = 0;
  for (let i = 0; i < candidates.length; i++) {
    if (freshness[i]) {
      selection[candidates[i].key] = false;
      upToDateOutputs++;
    }
  }

  return {
    selection,
    hasWork: hasSelectedAlgorithm(selection),
    upToDateOutputs,
  };
}

async function processCompressibleFile(
  filePath: string,
  sourceStat: Stats | undefined,
  config: ResolvedCompressionConfig,
  flags: { skipUpToDate: boolean; dryRun: boolean },
): Promise<TextCompressionResult> {
  const plan = await resolveNeededCompression(
    filePath,
    sourceStat,
    config,
    flags.skipUpToDate,
  );
  if (!plan.hasWork) {
    return {
      compressedFiles: [],
      entries: [],
      upToDateOutputs: plan.upToDateOutputs,
    };
  }

  const contents = await fs.readFile(filePath);
  const variants = await compressBuffer(contents, config, plan.selection);

  if (!flags.dryRun) {
    await Promise.all(
      variants.map((variant) =>
        fs.writeFile(`${filePath}${variant.extension}`, variant.contents),
      ),
    );
  }

  const compressedFiles: string[] = [];
  const entries: CompressionFileEntry[] = [];
  for (const variant of variants) {
    const outputPath = `${filePath}${variant.extension}`;
    compressedFiles.push(outputPath);
    entries.push({
      sourcePath: filePath,
      outputPath,
      kind: 'compressed',
      originalBytes: contents.byteLength,
      outputBytes: variant.contents.byteLength,
    });
  }

  return {
    compressedFiles,
    entries,
    upToDateOutputs: plan.upToDateOutputs,
  };
}

async function checkFormatFreshness(
  enabled: boolean,
  outputPath: string,
  sourceStat: Stats | undefined,
  skipUpToDate: boolean,
): Promise<boolean> {
  if (!enabled || !skipUpToDate || !sourceStat) {
    return false;
  }
  return isOutputUpToDate(outputPath, sourceStat.mtimeMs);
}

async function resolveNeededImageFormats(
  imageBasePath: string,
  imageFormats: ImageFormatOptions,
  sourceStat: Stats | undefined,
  skipUpToDate: boolean,
): Promise<ImageFormatPlan> {
  const [avifFresh, webpFresh] = await Promise.all([
    checkFormatFreshness(
      Boolean(imageFormats.avif),
      `${imageBasePath}.avif`,
      sourceStat,
      skipUpToDate,
    ),
    checkFormatFreshness(
      Boolean(imageFormats.webp),
      `${imageBasePath}.webp`,
      sourceStat,
      skipUpToDate,
    ),
  ]);

  const effectiveFormats: ImageFormatOptions = {
    ...(imageFormats.avif && !avifFresh ? { avif: imageFormats.avif } : {}),
    ...(imageFormats.webp && !webpFresh ? { webp: imageFormats.webp } : {}),
  };

  const upToDateOutputs = Number(avifFresh) + Number(webpFresh);
  const hasWork = Boolean(effectiveFormats.avif || effectiveFormats.webp);
  return { effectiveFormats, hasWork, upToDateOutputs };
}

async function processImageFile(
  filePath: string,
  sourceStat: Stats | undefined,
  config: ResolvedCompressionConfig,
  flags: { skipUpToDate: boolean; dryRun: boolean },
): Promise<ImageConversionResult> {
  if (!config.imageFormats) {
    return { imageFiles: [], entries: [], upToDateOutputs: 0 };
  }

  const plan = await resolveNeededImageFormats(
    getImageBasePath(filePath),
    config.imageFormats,
    sourceStat,
    flags.skipUpToDate,
  );
  if (!plan.hasWork) {
    return {
      imageFiles: [],
      entries: [],
      upToDateOutputs: plan.upToDateOutputs,
    };
  }

  const converted = await convertImageFile(filePath, plan.effectiveFormats, {
    skipIfLarger: config.skipIfLarger,
    dryRun: flags.dryRun,
    originalBytes: sourceStat?.size,
  });

  const imageFiles = converted.map((item) => item.outputPath);
  const entries: CompressionFileEntry[] = converted.map((item) => ({
    sourcePath: filePath,
    outputPath: item.outputPath,
    kind: 'image',
    originalBytes: item.originalBytes,
    outputBytes: item.outputBytes,
  }));

  return {
    imageFiles,
    entries,
    upToDateOutputs: plan.upToDateOutputs,
  };
}

async function processSingleFile(
  filePath: string,
  context: FileProcessingContext,
): Promise<PerFileOutcome> {
  throwIfAborted(context.signal);

  const relativePath = normalizeMatchPath(
    path.relative(context.directory, filePath),
  );
  if (shouldSkipFile(relativePath, context.config)) {
    return {
      compressedFiles: [],
      imageFiles: [],
      skipped: true,
      upToDateOutputs: 0,
      entries: [],
    };
  }

  const extension = getNormalizedExtension(filePath);
  const isCompressible = context.config.compressibleExtensions.has(extension);
  const isConvertibleImage =
    Boolean(context.config.imageFormats) &&
    context.config.imageExtensions.has(extension);

  if (!isCompressible && !isConvertibleImage) {
    return {
      compressedFiles: [],
      imageFiles: [],
      skipped: false,
      upToDateOutputs: 0,
      entries: [],
    };
  }

  const sourceStat =
    context.skipUpToDate || isConvertibleImage
      ? await fs.stat(filePath)
      : undefined;
  const flags = {
    skipUpToDate: context.skipUpToDate,
    dryRun: context.dryRun,
  };

  const [textResult, imageResult] = await Promise.all([
    isCompressible
      ? processCompressibleFile(filePath, sourceStat, context.config, flags)
      : undefined,
    isConvertibleImage
      ? processImageFile(filePath, sourceStat, context.config, flags)
      : undefined,
  ]);

  return {
    compressedFiles: textResult?.compressedFiles ?? [],
    imageFiles: imageResult?.imageFiles ?? [],
    skipped: false,
    upToDateOutputs:
      (textResult?.upToDateOutputs ?? 0) + (imageResult?.upToDateOutputs ?? 0),
    entries: [...(textResult?.entries ?? []), ...(imageResult?.entries ?? [])],
  };
}

function aggregateDirectoryResult(
  files: readonly string[],
  perFileResults: readonly PerFileOutcome[],
): DirectoryCompressionResult {
  const compressedFiles: string[] = [];
  const imageFiles: string[] = [];
  const skippedFiles: string[] = [];
  const entries: CompressionFileEntry[] = [];
  let upToDateOutputs = 0;
  let totalOriginalBytes = 0;
  let totalOutputBytes = 0;

  perFileResults.forEach((outcome, index) => {
    if (outcome.skipped) {
      skippedFiles.push(files[index]);
    }
    upToDateOutputs += outcome.upToDateOutputs;
    compressedFiles.push(...outcome.compressedFiles);
    imageFiles.push(...outcome.imageFiles);
    for (const entry of outcome.entries) {
      entries.push(entry);
      totalOriginalBytes += entry.originalBytes;
      totalOutputBytes += entry.outputBytes;
    }
  });

  return {
    compressedFiles,
    imageFiles,
    skippedFiles,
    entries,
    stats: {
      scannedFiles: files.length,
      skippedFiles: skippedFiles.length,
      upToDateOutputs,
      totalOriginalBytes,
      totalOutputBytes,
      savedBytes: totalOriginalBytes - totalOutputBytes,
    },
  };
}

export async function compressDirectory(
  options: DirectoryCompressionOptions,
): Promise<DirectoryCompressionResult> {
  validateDirectoryOptions(options);

  const skipUpToDate = options.skipUpToDate ?? false;
  const dryRun = options.dryRun ?? false;
  const followSymlinks = options.followSymlinks ?? false;
  const signal = options.signal;

  throwIfAborted(signal);

  const directory = path.resolve(options.directory);
  await assertValidDirectory(directory);

  const config = resolveCompressionConfig(options);
  const files = await listFiles(directory, followSymlinks, signal);

  const context: FileProcessingContext = {
    directory,
    config,
    skipUpToDate,
    dryRun,
    signal,
  };

  const perFileResults = await mapWithConcurrency(
    files,
    config.concurrency,
    (filePath) => processSingleFile(filePath, context),
    signal,
  );

  return aggregateDirectoryResult(files, perFileResults);
}
