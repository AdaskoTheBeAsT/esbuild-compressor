import { promises as fs } from 'node:fs';
import * as path from 'node:path';

import type {
  CompressionPluginOptions,
  ImageFormatOptions,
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

async function assertValidDirectory(directory: string): Promise<void> {
  let stat;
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
  const files: string[] = [];

  for (const entry of entries) {
    throwIfAborted(signal);
    const entryPath = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      if (followSymlinks) {
        const realPath = await fs.realpath(entryPath);
        if (visited.has(realPath)) {
          continue;
        }
        visited.add(realPath);
      }
      files.push(
        ...(await listFiles(entryPath, followSymlinks, signal, visited)),
      );
      continue;
    }

    if (entry.isFile()) {
      files.push(entryPath);
      continue;
    }

    if (followSymlinks && entry.isSymbolicLink()) {
      let targetStat;
      try {
        targetStat = await fs.stat(entryPath);
      } catch {
        console.warn(`Skipping broken symlink: ${entryPath}`);
        continue;
      }

      if (targetStat.isDirectory()) {
        const realPath = await fs.realpath(entryPath);
        if (visited.has(realPath)) {
          continue;
        }
        visited.add(realPath);
        files.push(
          ...(await listFiles(entryPath, followSymlinks, signal, visited)),
        );
      } else if (targetStat.isFile()) {
        files.push(entryPath);
      }
    }
  }

  return files;
}

export async function compressDirectory(
  options: DirectoryCompressionOptions,
): Promise<DirectoryCompressionResult> {
  if (
    typeof options.directory !== 'string' ||
    options.directory.trim().length === 0
  ) {
    throw new TypeError('directory must be a non-empty string.');
  }

  if (
    options.skipUpToDate !== undefined &&
    typeof options.skipUpToDate !== 'boolean'
  ) {
    throw new TypeError('skipUpToDate must be a boolean.');
  }

  if (options.dryRun !== undefined && typeof options.dryRun !== 'boolean') {
    throw new TypeError('dryRun must be a boolean.');
  }

  if (
    options.followSymlinks !== undefined &&
    typeof options.followSymlinks !== 'boolean'
  ) {
    throw new TypeError('followSymlinks must be a boolean.');
  }

  const skipUpToDate = options.skipUpToDate ?? false;
  const dryRun = options.dryRun ?? false;
  const followSymlinks = options.followSymlinks ?? false;
  const signal = options.signal;

  throwIfAborted(signal);

  const directory = path.resolve(options.directory);
  await assertValidDirectory(directory);

  const config = resolveCompressionConfig(options);
  const files = await listFiles(directory, followSymlinks, signal);

  const perFileResults = await mapWithConcurrency(
    files,
    config.concurrency,
    async (filePath): Promise<PerFileOutcome> => {
      throwIfAborted(signal);

      const relativePath = normalizeMatchPath(
        path.relative(directory, filePath),
      );
      if (shouldSkipFile(relativePath, config)) {
        return {
          compressedFiles: [],
          imageFiles: [],
          skipped: true,
          upToDateOutputs: 0,
          entries: [],
        };
      }

      const extension = getNormalizedExtension(filePath);
      const isCompressible = config.compressibleExtensions.has(extension);
      const isConvertibleImage =
        Boolean(config.imageFormats) && config.imageExtensions.has(extension);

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
        skipUpToDate || isConvertibleImage
          ? await fs.stat(filePath)
          : undefined;

      const compressedFiles: string[] = [];
      const imageFiles: string[] = [];
      const entries: CompressionFileEntry[] = [];
      let upToDateOutputs = 0;

      if (isCompressible) {
        let needGzip = config.gzipEnabled;
        let needBrotli = config.brotliEnabled;
        let needZstd = Boolean(config.zstdOptions);

        if (skipUpToDate && sourceStat) {
          const [gzipFresh, brotliFresh, zstdFresh] = await Promise.all([
            needGzip
              ? isOutputUpToDate(`${filePath}.gz`, sourceStat.mtimeMs)
              : false,
            needBrotli
              ? isOutputUpToDate(`${filePath}.br`, sourceStat.mtimeMs)
              : false,
            needZstd
              ? isOutputUpToDate(`${filePath}.zst`, sourceStat.mtimeMs)
              : false,
          ]);

          if (gzipFresh) {
            needGzip = false;
            upToDateOutputs++;
          }
          if (brotliFresh) {
            needBrotli = false;
            upToDateOutputs++;
          }
          if (zstdFresh) {
            needZstd = false;
            upToDateOutputs++;
          }
        }

        if (needGzip || needBrotli || needZstd) {
          const contents = await fs.readFile(filePath);
          const variants = await compressBuffer(contents, config, {
            gzip: needGzip,
            brotli: needBrotli,
            zstd: needZstd,
          });

          if (!dryRun) {
            await Promise.all(
              variants.map((variant) =>
                fs.writeFile(
                  `${filePath}${variant.extension}`,
                  variant.contents,
                ),
              ),
            );
          }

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
        }
      }

      if (isConvertibleImage && config.imageFormats) {
        const effectiveFormats: ImageFormatOptions = {};
        const imageBasePath = getImageBasePath(filePath);

        if (config.imageFormats.avif) {
          if (
            skipUpToDate &&
            sourceStat &&
            (await isOutputUpToDate(
              `${imageBasePath}.avif`,
              sourceStat.mtimeMs,
            ))
          ) {
            upToDateOutputs++;
          } else {
            effectiveFormats.avif = config.imageFormats.avif;
          }
        }

        if (config.imageFormats.webp) {
          if (
            skipUpToDate &&
            sourceStat &&
            (await isOutputUpToDate(
              `${imageBasePath}.webp`,
              sourceStat.mtimeMs,
            ))
          ) {
            upToDateOutputs++;
          } else {
            effectiveFormats.webp = config.imageFormats.webp;
          }
        }

        if (effectiveFormats.avif || effectiveFormats.webp) {
          const converted = await convertImageFile(filePath, effectiveFormats, {
            skipIfLarger: config.skipIfLarger,
            dryRun,
            originalBytes: sourceStat?.size,
          });

          for (const item of converted) {
            imageFiles.push(item.outputPath);
            entries.push({
              sourcePath: filePath,
              outputPath: item.outputPath,
              kind: 'image',
              originalBytes: item.originalBytes,
              outputBytes: item.outputBytes,
            });
          }
        }
      }

      return {
        compressedFiles,
        imageFiles,
        skipped: false,
        upToDateOutputs,
        entries,
      };
    },
    signal,
  );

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
