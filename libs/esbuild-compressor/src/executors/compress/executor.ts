import * as path from 'node:path';

import type { DirectoryCompressionOptions } from '../../lib/directory-compressor';
import { compressDirectory } from '../../lib/directory-compressor';

export type CompressExecutorOptions = DirectoryCompressionOptions & {
  verbose?: boolean;
};

export type CompressExecutorContext = {
  root?: string;
};

export type CompressExecutorResult = {
  success: boolean;
};

export async function compressExecutor(
  options: CompressExecutorOptions,
  context: CompressExecutorContext = {},
): Promise<CompressExecutorResult> {
  const { verbose, ...compressionOptions } = options;
  const directory =
    context.root && !path.isAbsolute(compressionOptions.directory)
      ? path.resolve(context.root, compressionOptions.directory)
      : path.resolve(compressionOptions.directory);

  const result = await compressDirectory({
    ...compressionOptions,
    directory,
  });

  if (verbose) {
    for (const entry of result.entries) {
      const rel = path
        .relative(directory, entry.outputPath)
        .split(path.sep)
        .join('/');
      console.log(
        `  ${compressionOptions.dryRun ? '[dry-run] ' : ''}${rel} (${entry.originalBytes} B -> ${entry.outputBytes} B)`,
      );
    }
  }

  const prefix = compressionOptions.dryRun
    ? '[dry-run] Would generate'
    : 'Generated';
  const upToDateSuffix =
    result.stats.upToDateOutputs > 0
      ? ` (${result.stats.upToDateOutputs} up-to-date)`
      : '';

  console.log(
    `${prefix} ${result.compressedFiles.length} compressed and ${result.imageFiles.length} image files.${upToDateSuffix}`,
  );

  return { success: true };
}

export default compressExecutor;
