import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';

import type { OutputFile, Plugin } from 'esbuild';

import type {
  CompressionPluginOptions,
  ResolvedCompressionConfig,
} from './compression-core';
import {
  compressBuffer,
  convertImageBuffer,
  convertImageFile,
  getImageBasePath,
  getNormalizedExtension,
  mapWithConcurrency,
  normalizeMatchPath,
  resolveCompressionConfig,
  shouldSkipFile,
} from './compression-core';

export type { CompressionPluginOptions } from './compression-core';

function createCompressedOutputFile(
  filePath: string,
  contents: Uint8Array,
): OutputFile {
  return {
    path: filePath,
    contents,
    hash: createHash('sha256').update(contents).digest('hex'),
    get text() {
      return Buffer.from(contents).toString('utf8');
    },
  };
}

async function processInMemoryOutputs(
  outputFiles: OutputFile[],
  config: ResolvedCompressionConfig,
): Promise<void> {
  const filesToProcess = [...outputFiles];
  const derivedFiles = await mapWithConcurrency(
    filesToProcess,
    config.concurrency,
    async (outputFile) => {
      const matchPath = normalizeMatchPath(outputFile.path);
      if (shouldSkipFile(matchPath, config)) {
        return [];
      }

      const extension = getNormalizedExtension(outputFile.path);
      const created: OutputFile[] = [];

      if (config.compressibleExtensions.has(extension)) {
        const variants = await compressBuffer(outputFile.contents, config);
        for (const variant of variants) {
          created.push(
            createCompressedOutputFile(
              `${outputFile.path}${variant.extension}`,
              variant.contents,
            ),
          );
        }
      }

      if (config.imageFormats && config.imageExtensions.has(extension)) {
        const imageBasePath = getImageBasePath(outputFile.path);
        const imageVariants = await convertImageBuffer(
          outputFile.contents,
          config.imageFormats,
          { skipIfLarger: config.skipIfLarger },
        );
        for (const variant of imageVariants) {
          created.push(
            createCompressedOutputFile(
              `${imageBasePath}${variant.extension}`,
              variant.contents,
            ),
          );
        }
      }

      return created;
    },
  );

  outputFiles.push(...derivedFiles.flat());
}

async function processDiskOutputs(
  outputPaths: string[],
  workingDir: string,
  config: ResolvedCompressionConfig,
): Promise<void> {
  await mapWithConcurrency(
    outputPaths,
    config.concurrency,
    async (outputPath) => {
      if (outputPath === '<stdout>') {
        return;
      }

      const matchPath = normalizeMatchPath(outputPath);
      if (shouldSkipFile(matchPath, config)) {
        return;
      }

      const extension = getNormalizedExtension(outputPath);
      const shouldCompress = config.compressibleExtensions.has(extension);
      const shouldConvertImage =
        Boolean(config.imageFormats) && config.imageExtensions.has(extension);

      if (!shouldCompress && !shouldConvertImage) {
        return;
      }

      const absolutePath = path.resolve(workingDir, outputPath);

      if (shouldCompress) {
        const contents = await fs.readFile(absolutePath);
        const variants = await compressBuffer(contents, config);
        await Promise.all(
          variants.map((variant) =>
            fs.writeFile(
              `${absolutePath}${variant.extension}`,
              variant.contents,
            ),
          ),
        );
      }

      if (shouldConvertImage && config.imageFormats) {
        await convertImageFile(absolutePath, config.imageFormats, {
          skipIfLarger: config.skipIfLarger,
        });
      }
    },
  );
}

export default function compressionPlugin(
  options?: CompressionPluginOptions,
): Plugin {
  const config = resolveCompressionConfig(options);

  return {
    name: 'compress-plugin',
    setup(build) {
      // Enable metafile automatically when esbuild writes to disk so onEnd knows every emitted path.
      if (build.initialOptions && build.initialOptions.write !== false) {
        build.initialOptions.metafile = true;
      }

      build.onEnd(async (result) => {
        if (result.errors && result.errors.length > 0) {
          return;
        }

        if (result.outputFiles) {
          await processInMemoryOutputs(result.outputFiles, config);
          return;
        }

        if (result.metafile?.outputs) {
          const workingDir =
            build.initialOptions?.absWorkingDir ?? process.cwd();
          await processDiskOutputs(
            Object.keys(result.metafile.outputs),
            workingDir,
            config,
          );
        }
      });
    },
  };
}
