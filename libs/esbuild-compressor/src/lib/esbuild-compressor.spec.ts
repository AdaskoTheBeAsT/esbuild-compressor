import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  brotliDecompressSync,
  gunzipSync,
  constants as zlibConstants,
  zstdDecompressSync,
} from 'node:zlib';

import type {
  BuildResult,
  OnEndResult,
  OutputFile,
  PluginBuild,
} from 'esbuild';
import * as esbuild from 'esbuild';
import sharp from 'sharp';

import {
  CLI_USAGE,
  loadConfigFile,
  parseCliArgs,
  runCli,
  validateConfigObject,
} from '../cli';
import { compressExecutor } from '../executors/compress/executor';
import * as publicExports from '../index';
import {
  convertImageBuffer,
  mapWithConcurrency,
  resolveCompressionConfig,
} from './compression-core';
import { compressDirectory } from './directory-compressor';
import compressionPlugin from './esbuild-compressor';

async function createTestPng(
  filePath: string,
  color = '#ff0000',
): Promise<void> {
  await sharp({
    create: {
      width: 4,
      height: 4,
      channels: 3,
      background: color,
    },
  })
    .png()
    .toFile(filePath);
}

describe('compression-core', () => {
  test('merges custom Brotli params onto defaults instead of replacing them', () => {
    const config = resolveCompressionConfig({
      brotliOptions: {
        params: {
          BROTLI_PARAM_QUALITY: 6,
        },
      },
    });

    expect(config.brotliOptions.params).toEqual({
      [zlibConstants.BROTLI_PARAM_QUALITY]: 6,
      [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
    });
  });

  test('validates threshold and concurrency bounds', () => {
    expect(() => resolveCompressionConfig({ threshold: -1 })).toThrow(
      RangeError,
    );
    expect(() => resolveCompressionConfig({ threshold: Number.NaN })).toThrow(
      RangeError,
    );
    expect(() => resolveCompressionConfig({ concurrency: 0 })).toThrow(
      RangeError,
    );
    expect(() => resolveCompressionConfig({ concurrency: 1.5 })).toThrow(
      RangeError,
    );
  });

  test('mapWithConcurrency preserves order and handles empty input', async () => {
    expect(await mapWithConcurrency([], 4, async (n: number) => n * 2)).toEqual(
      [],
    );

    const output = await mapWithConcurrency([1, 2, 3, 4, 5], 2, async (n) => {
      await new Promise((resolve) => setTimeout(resolve, (6 - n) * 2));
      return n * 10;
    });

    expect(output).toEqual([10, 20, 30, 40, 50]);
  });

  test('re-exports public API from package index', () => {
    expect(publicExports.default).toBe(compressionPlugin);
    expect(publicExports.compressDirectory).toBe(compressDirectory);
    expect(publicExports.compressExecutor).toBe(compressExecutor);
    expect(typeof publicExports.isZstdSupported).toBe('function');
  });
});

describe('compressionPlugin', () => {
  let onEndCallback: (
    result: BuildResult,
  ) => OnEndResult | null | void | Promise<OnEndResult | null | void>;

  const fakeBuild: Partial<PluginBuild> = {
    onEnd(
      callback: (
        result: BuildResult,
      ) => OnEndResult | null | void | Promise<OnEndResult | null | void>,
    ): void {
      onEndCallback = callback;
    },
  };

  test('adds compressed output files for a compressible extension', async () => {
    const plugin = compressionPlugin();
    plugin.setup(fakeBuild as PluginBuild);

    const fakeOutputFile: OutputFile = {
      path: 'test.js',
      contents: Buffer.from('hello world'),
      hash: 'fake-hash',
      text: 'hello world',
    };

    const result: BuildResult = {
      outputFiles: [fakeOutputFile],
      errors: [],
      warnings: [],
      metafile: {
        inputs: {},
        outputs: {},
      },
      mangleCache: {},
    };
    await onEndCallback(result);

    expect(result.outputFiles).toHaveLength(3);
    const gzipFile = result.outputFiles[1];
    const brotliFile = result.outputFiles[2];
    expect(gzipFile.path).toBe('test.js.gz');
    expect(brotliFile.path).toBe('test.js.br');
    expect(gunzipSync(gzipFile.contents).toString()).toBe('hello world');
    expect(brotliDecompressSync(brotliFile.contents).toString()).toBe(
      'hello world',
    );
    expect(typeof gzipFile.text).toBe('string');
  });

  test('skips files matching the skipFilesPattern', async () => {
    const plugin = compressionPlugin({ skipFilesPattern: 'skip-me\\.js$' });
    plugin.setup(fakeBuild as PluginBuild);

    const fakeOutputFile: OutputFile = {
      path: 'skip-me.js',
      contents: Buffer.from('should be skipped'),
      hash: 'fake-hash',
      text: 'should be skipped',
    };

    const result: BuildResult = {
      outputFiles: [fakeOutputFile],
      errors: [],
      warnings: [],
      metafile: {
        inputs: {},
        outputs: {},
      },
      mangleCache: {},
    };
    await onEndCallback(result);

    expect(result.outputFiles).toHaveLength(1);
  });

  test('does not compress files with a non-compressible or missing extension and matches case-insensitively', async () => {
    const plugin = compressionPlugin();
    plugin.setup(fakeBuild as PluginBuild);

    const result: BuildResult = {
      outputFiles: [
        {
          path: 'image.png',
          contents: Buffer.from('image data'),
          hash: 'fake-hash',
          text: 'image data',
        },
        {
          path: 'LICENSE',
          contents: Buffer.from('MIT License'),
          hash: 'fake-hash',
          text: 'MIT License',
        },
        {
          path: 'APP.JS',
          contents: Buffer.from('console.log("upper");'),
          hash: 'fake-hash',
          text: 'console.log("upper");',
        },
      ],
      errors: [],
      warnings: [],
      metafile: { inputs: {}, outputs: {} },
      mangleCache: {},
    };
    await onEndCallback(result);

    expect(result.outputFiles.map((file) => file.path)).toEqual([
      'image.png',
      'LICENSE',
      'APP.JS',
      'APP.JS.gz',
      'APP.JS.br',
    ]);
  });

  test('does nothing if outputFiles and metafile are undefined or build has errors', async () => {
    const plugin = compressionPlugin();
    plugin.setup(fakeBuild as PluginBuild);

    const emptyResult: BuildResult = {} as BuildResult;
    await onEndCallback(emptyResult);
    expect(emptyResult.outputFiles).toBeUndefined();

    const erroredResult: BuildResult = {
      outputFiles: [
        {
          path: 'broken.js',
          contents: Buffer.from('broken'),
          hash: 'fake-hash',
          text: 'broken',
        },
      ],
      errors: [
        {
          id: 'err',
          pluginName: 'test',
          text: 'build failed',
          location: null,
          notes: [],
          detail: undefined,
        },
      ],
      warnings: [],
      metafile: { inputs: {}, outputs: {} },
      mangleCache: {},
    };
    await onEndCallback(erroredResult);
    expect(erroredResult.outputFiles).toHaveLength(1);
  });

  test('accepts custom Brotli parameters', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation();
    const plugin = compressionPlugin({
      brotliOptions: {
        params: {
          BROTLI_PARAM_QUALITY: 4,
          '1': 4,
          UNKNOWN_PARAMETER: 1,
        },
      },
    });
    plugin.setup(fakeBuild as PluginBuild);

    const result: BuildResult = {
      outputFiles: [
        {
          path: 'custom.js',
          contents: Buffer.from('custom options'),
          hash: 'fake-hash',
          text: 'custom options',
        },
      ],
      errors: [],
      warnings: [],
      metafile: { inputs: {}, outputs: {} },
      mangleCache: {},
    };
    await onEndCallback(result);

    expect(result.outputFiles).toHaveLength(3);
    expect(warnSpy).toHaveBeenCalledWith(
      'Unknown Brotli parameter key: UNKNOWN_PARAMETER',
    );
    warnSpy.mockRestore();
  });

  test('adds a zstd variant when zstd compression is enabled', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation();
    const plugin = compressionPlugin({
      zstdOptions: {
        params: {
          ZSTD_c_compressionLevel: 22,
          '101': 0,
          UNKNOWN_PARAMETER: 1,
        },
      },
    });
    plugin.setup(fakeBuild as PluginBuild);

    const result: BuildResult = {
      outputFiles: [
        {
          path: 'zstd.js',
          contents: Buffer.from('zstd content'),
          hash: 'fake-hash',
          text: 'zstd content',
        },
      ],
      errors: [],
      warnings: [],
      metafile: { inputs: {}, outputs: {} },
      mangleCache: {},
    };
    await onEndCallback(result);

    expect(result.outputFiles).toHaveLength(4);
    const zstdFile = result.outputFiles[3];
    expect(zstdFile.path).toBe('zstd.js.zst');
    expect(zstdDecompressSync(zstdFile.contents).toString()).toBe(
      'zstd content',
    );
    expect(warnSpy).toHaveBeenCalledWith(
      'Unknown Zstd parameter key: UNKNOWN_PARAMETER',
    );
    warnSpy.mockRestore();
  });

  test('honors gzip, brotli, threshold, and skipIfLarger options', async () => {
    const plugin = compressionPlugin({
      gzip: true,
      brotli: true,
      zstd: true,
      threshold: 20,
      skipIfLarger: true,
    });
    plugin.setup(fakeBuild as PluginBuild);

    const repetitive = 'console.log("hello world");\n'.repeat(20);
    const result: BuildResult = {
      outputFiles: [
        {
          path: 'tiny.js',
          contents: Buffer.from('short'),
          hash: 'h1',
          text: 'short',
        },
        {
          path: 'incompressible.js',
          contents: Buffer.from('0123456789abcdefghij!@#$%'),
          hash: 'h2',
          text: '0123456789abcdefghij!@#$%',
        },
        {
          path: 'compressible.js',
          contents: Buffer.from(repetitive),
          hash: 'h3',
          text: repetitive,
        },
      ],
      errors: [],
      warnings: [],
      metafile: { inputs: {}, outputs: {} },
      mangleCache: {},
    };
    await onEndCallback(result);

    const paths = result.outputFiles.map((file) => file.path);
    expect(paths).not.toContain('tiny.js.gz');
    expect(paths).not.toContain('tiny.js.br');
    expect(paths).not.toContain('incompressible.js.gz');
    expect(paths).toContain('compressible.js.gz');
    expect(paths).toContain('compressible.js.br');
    expect(paths).toContain('compressible.js.zst');
  });

  test('honors gzip and brotli toggles', async () => {
    const plugin = compressionPlugin({ gzip: false, zstd: true });
    plugin.setup(fakeBuild as PluginBuild);

    const result: BuildResult = {
      outputFiles: [
        {
          path: 'toggles.js',
          contents: Buffer.from('toggles'),
          hash: 'fake-hash',
          text: 'toggles',
        },
      ],
      errors: [],
      warnings: [],
      metafile: { inputs: {}, outputs: {} },
      mangleCache: {},
    };
    await onEndCallback(result);

    expect(result.outputFiles.map((file) => file.path)).toEqual([
      'toggles.js',
      'toggles.js.br',
      'toggles.js.zst',
    ]);
  });

  test('omits the zstd variant when zstd is disabled explicitly', async () => {
    const plugin = compressionPlugin({
      zstd: false,
      zstdOptions: { params: { ZSTD_c_compressionLevel: 22 } },
    });
    plugin.setup(fakeBuild as PluginBuild);

    const result: BuildResult = {
      outputFiles: [
        {
          path: 'no-zstd.js',
          contents: Buffer.from('no zstd'),
          hash: 'fake-hash',
          text: 'no zstd',
        },
      ],
      errors: [],
      warnings: [],
      metafile: { inputs: {}, outputs: {} },
      mangleCache: {},
    };
    await onEndCallback(result);

    expect(result.outputFiles).toHaveLength(3);
  });

  describe('real esbuild integration', () => {
    let workDir: string;

    beforeEach(async () => {
      workDir = await fs.mkdtemp(
        path.join(os.tmpdir(), 'esbuild-compressor-plugin-'),
      );
      await fs.mkdir(path.join(workDir, 'src'), { recursive: true });
      await createTestPng(path.join(workDir, 'src', 'logo.png'));
      await fs.writeFile(
        path.join(workDir, 'src', 'styles.css'),
        'body { color: #222; background: #fff; }\n'.repeat(10),
      );
      await fs.writeFile(
        path.join(workDir, 'src', 'app.js'),
        [
          "import './styles.css';",
          "import logo from './logo.png';",
          'export const app = () => console.log("hello", logo);',
        ].join('\n'),
      );
      await fs.writeFile(
        path.join(workDir, 'src', 'env-config.js'),
        'window.__ENV__ = { api: "https://example.test" };',
      );
    });

    afterEach(async () => {
      await fs.rm(workDir, { recursive: true, force: true });
    });

    test('compresses disk outputs automatically with default write: true via metafile', async () => {
      const outdir = path.join(workDir, 'dist');

      await esbuild.build({
        absWorkingDir: workDir,
        entryPoints: ['src/app.js', 'src/env-config.js'],
        bundle: true,
        outdir: 'dist',
        assetNames: '[name]',
        loader: { '.png': 'file' },
        plugins: [
          compressionPlugin({
            skipFilesPattern: 'env-config\\.js$',
            zstd: true,
            imageFormats: {
              avif: { quality: 50 },
              webp: { quality: 75 },
            },
          }),
        ],
      });

      const appJs = await fs.readFile(path.join(outdir, 'app.js'));
      const appGz = await fs.readFile(path.join(outdir, 'app.js.gz'));
      const appBr = await fs.readFile(path.join(outdir, 'app.js.br'));
      const appZst = await fs.readFile(path.join(outdir, 'app.js.zst'));

      expect(gunzipSync(appGz).equals(appJs)).toBe(true);
      expect(brotliDecompressSync(appBr).equals(appJs)).toBe(true);
      expect(zstdDecompressSync(appZst).equals(appJs)).toBe(true);

      await expect(
        fs.access(path.join(outdir, 'app.css.gz')),
      ).resolves.toBeUndefined();
      await expect(
        fs.access(path.join(outdir, 'app.css.br')),
      ).resolves.toBeUndefined();
      await expect(
        fs.access(path.join(outdir, 'logo.avif')),
      ).resolves.toBeUndefined();
      await expect(
        fs.access(path.join(outdir, 'logo.webp')),
      ).resolves.toBeUndefined();
      await expect(
        fs.access(path.join(outdir, 'env-config.js.gz')),
      ).rejects.toThrow();
    });

    test('supports in-memory outputFiles with write: false including imageFormats', async () => {
      const result = await esbuild.build({
        absWorkingDir: workDir,
        entryPoints: ['src/app.js'],
        bundle: true,
        outdir: 'dist',
        write: false,
        assetNames: '[name]',
        loader: { '.png': 'file' },
        plugins: [
          compressionPlugin({
            imageFormats: {
              avif: { quality: 50 },
              webp: { quality: 75 },
            },
          }),
        ],
      });

      const relativePaths = result.outputFiles.map((file) =>
        path.relative(workDir, file.path).split(path.sep).join('/'),
      );

      expect(relativePaths).toContain('dist/app.js.gz');
      expect(relativePaths).toContain('dist/app.js.br');
      expect(relativePaths).toContain('dist/app.css.gz');
      expect(relativePaths).toContain('dist/app.css.br');
      expect(relativePaths).toContain('dist/logo.avif');
      expect(relativePaths).toContain('dist/logo.webp');
    });
  });
});

describe('compressDirectory', () => {
  let directory: string;

  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'esbuild-compressor-'));
  });

  afterEach(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });

  test('compresses final assets and creates configured image formats', async () => {
    await Promise.all([
      fs.writeFile(path.join(directory, 'main.js'), 'console.log("main");'),
      fs.writeFile(path.join(directory, 'styles.css'), 'body { color: red; }'),
      fs.writeFile(path.join(directory, 'env-config.js'), 'window.env = {};'),
      createTestPng(path.join(directory, 'logo.png')),
    ]);

    const result = await compressDirectory({
      directory,
      extensions: ['.js', '.css'],
      skipFilesPattern: 'env-config.*\\.js$',
      concurrency: 2,
      imageFormats: {
        avif: { quality: 50 },
        webp: { quality: 75 },
      },
    });

    expect(result.compressedFiles).toHaveLength(4);
    expect(result.imageFiles).toHaveLength(2);
    await expect(
      fs.access(path.join(directory, 'main.js.gz')),
    ).resolves.toBeUndefined();
    await expect(
      fs.access(path.join(directory, 'styles.css.br')),
    ).resolves.toBeUndefined();
    await expect(
      fs.access(path.join(directory, 'env-config.js.gz')),
    ).rejects.toThrow();
    await expect(
      fs.access(path.join(directory, 'logo.avif')),
    ).resolves.toBeUndefined();
    await expect(
      fs.access(path.join(directory, 'logo.webp')),
    ).resolves.toBeUndefined();
  });

  test('uses defaults recursively and accepts custom compression options', async () => {
    const nestedDirectory = path.join(directory, 'nested');
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation();
    await fs.mkdir(nestedDirectory);
    await fs.writeFile(
      path.join(nestedDirectory, 'routes.json'),
      '{"routes":[]}',
    );

    const result = await compressDirectory({
      directory,
      gzipOptions: { level: 6 },
      brotliOptions: {
        params: {
          BROTLI_PARAM_QUALITY: 4,
          '1': 4,
          UNKNOWN_PARAMETER: 1,
        },
      },
    });

    expect(result.compressedFiles).toEqual([
      path.join(nestedDirectory, 'routes.json.gz'),
      path.join(nestedDirectory, 'routes.json.br'),
    ]);
    expect(warnSpy).toHaveBeenCalledWith(
      'Unknown Brotli parameter key: UNKNOWN_PARAMETER',
    );
    warnSpy.mockRestore();
  });

  test('writes zstd variants when enabled with default parameters', async () => {
    await fs.writeFile(path.join(directory, 'app.js'), 'console.log("app");');

    const result = await compressDirectory({
      directory,
      extensions: ['.js'],
      zstd: true,
    });

    expect(result.compressedFiles).toEqual([
      path.join(directory, 'app.js.gz'),
      path.join(directory, 'app.js.br'),
      path.join(directory, 'app.js.zst'),
    ]);
    expect(
      zstdDecompressSync(
        await fs.readFile(path.join(directory, 'app.js.zst')),
      ).toString(),
    ).toBe('console.log("app");');
  });

  test('can emit only brotli variants', async () => {
    await fs.writeFile(path.join(directory, 'only.js'), 'console.log("only");');

    const result = await compressDirectory({
      directory,
      extensions: ['.js'],
      gzip: false,
    });

    expect(result.compressedFiles).toEqual([
      path.join(directory, 'only.js.br'),
    ]);
    await expect(
      fs.access(path.join(directory, 'only.js.gz')),
    ).rejects.toThrow();
  });

  test.each([
    ['avif', 'webp'],
    ['webp', 'avif'],
  ] as const)('can create only a %s image', async (format, missingFormat) => {
    await createTestPng(path.join(directory, 'icon.png'), '#00ff00');

    await compressDirectory({
      directory,
      imageFormats:
        format === 'avif'
          ? { avif: { quality: 50 } }
          : { webp: { quality: 75 } },
    });

    await expect(
      fs.access(path.join(directory, `icon.${format}`)),
    ).resolves.toBeUndefined();
    await expect(
      fs.access(path.join(directory, `icon.${missingFormat}`)),
    ).rejects.toThrow();
  });
});

describe('CLI', () => {
  let directory: string;

  beforeEach(async () => {
    directory = await fs.mkdtemp(
      path.join(os.tmpdir(), 'esbuild-compressor-cli-'),
    );
  });

  afterEach(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });

  test('prints help text with --help', async () => {
    const messages: string[] = [];
    await runCli(['--help'], (msg) => messages.push(msg));
    expect(messages).toEqual([CLI_USAGE]);
  });

  test('runs directly with CLI flags without a config file', async () => {
    await Promise.all([
      fs.writeFile(
        path.join(directory, 'bundle.js'),
        'console.log("cli");\n'.repeat(20),
      ),
      fs.writeFile(path.join(directory, 'env-config.js'), 'window.env = {};'),
      sharp({
        create: {
          width: 64,
          height: 64,
          channels: 3,
          background: '#336699',
        },
      })
        .png({ compressionLevel: 0 })
        .toFile(path.join(directory, 'hero.png')),
    ]);

    const messages: string[] = [];
    await runCli(
      [
        '--directory',
        directory,
        '--extensions',
        '.js,.css',
        '--skip',
        'env-config\\.js$',
        '--no-gzip',
        '--brotli',
        '--zstd',
        '--threshold',
        '10',
        '--skip-if-larger',
        '--concurrency',
        '2',
        '--image-extensions',
        '.png',
        '--avif-quality',
        '50',
        '--webp-quality',
        '75',
      ],
      (msg) => messages.push(msg),
    );

    expect(messages).toEqual(['Generated 2 compressed and 2 image files.']);
    await expect(
      fs.access(path.join(directory, 'bundle.js.gz')),
    ).rejects.toThrow();
    await expect(
      fs.access(path.join(directory, 'bundle.js.br')),
    ).resolves.toBeUndefined();
    await expect(
      fs.access(path.join(directory, 'bundle.js.zst')),
    ).resolves.toBeUndefined();
    await expect(
      fs.access(path.join(directory, 'env-config.js.br')),
    ).rejects.toThrow();
    await expect(
      fs.access(path.join(directory, 'hero.avif')),
    ).resolves.toBeUndefined();
    await expect(
      fs.access(path.join(directory, 'hero.webp')),
    ).resolves.toBeUndefined();
  });

  test('loads --config file and applies CLI flag overrides', async () => {
    const configPath = path.join(directory, 'compress.config.cjs');
    const outDir = path.join(directory, 'out');
    await fs.mkdir(outDir);
    await fs.writeFile(path.join(outDir, 'main.js'), 'console.log("cfg");');
    await fs.writeFile(
      configPath,
      `module.exports = { directory: ${JSON.stringify(outDir)}, gzip: true, brotli: true, zstd: true };`,
    );

    const messages: string[] = [];
    await runCli(
      ['-c', configPath, '--no-brotli', '--no-zstd', '--gzip'],
      (msg) => messages.push(msg),
    );

    expect(messages).toEqual(['Generated 1 compressed and 0 image files.']);
    await expect(
      fs.access(path.join(outDir, 'main.js.gz')),
    ).resolves.toBeUndefined();
    await expect(fs.access(path.join(outDir, 'main.js.br'))).rejects.toThrow();
    await expect(fs.access(path.join(outDir, 'main.js.zst'))).rejects.toThrow();
  });

  test('rejects invalid CLI arguments and missing directory', async () => {
    expect(() => parseCliArgs(['--unknown'])).toThrow(/Unknown argument/);
    expect(() => parseCliArgs(['--directory'])).toThrow(/Missing value/);
    expect(() => parseCliArgs(['--threshold', 'abc'])).toThrow(
      /Invalid numeric value/,
    );
    await expect(runCli([])).rejects.toThrow(/Usage: esbuild-compressor/);
  });
});

describe('compressExecutor', () => {
  let workspaceRoot: string;

  beforeEach(async () => {
    workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), 'esbuild-compressor-nx-'),
    );
    await fs.mkdir(path.join(workspaceRoot, 'dist', 'apps', 'ui', 'browser'), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(workspaceRoot, 'dist', 'apps', 'ui', 'browser', 'index.html'),
      '<!doctype html><html><body>Hello</body></html>',
    );
  });

  afterEach(async () => {
    await fs.rm(workspaceRoot, { recursive: true, force: true });
  });

  test('resolves relative directory against Nx workspace root and returns success', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation();

    const result = await compressExecutor(
      {
        directory: 'dist/apps/ui/browser',
        extensions: ['.html'],
      },
      { root: workspaceRoot },
    );

    expect(result).toEqual({ success: true });
    expect(logSpy).toHaveBeenCalledWith(
      'Generated 2 compressed and 0 image files.',
    );
    await expect(
      fs.access(
        path.join(
          workspaceRoot,
          'dist',
          'apps',
          'ui',
          'browser',
          'index.html.gz',
        ),
      ),
    ).resolves.toBeUndefined();
    await expect(
      fs.access(
        path.join(
          workspaceRoot,
          'dist',
          'apps',
          'ui',
          'browser',
          'index.html.br',
        ),
      ),
    ).resolves.toBeUndefined();

    logSpy.mockRestore();
  });

  test('supports dryRun, verbose, and skipUpToDate in compressExecutor', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation();

    const dryResult = await compressExecutor(
      {
        directory: 'dist/apps/ui/browser',
        extensions: ['.html'],
        dryRun: true,
        verbose: true,
      },
      { root: workspaceRoot },
    );
    expect(dryResult).toEqual({ success: true });
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        '[dry-run] Would generate 2 compressed and 0 image files.',
      ),
    );
    await expect(
      fs.access(
        path.join(
          workspaceRoot,
          'dist',
          'apps',
          'ui',
          'browser',
          'index.html.gz',
        ),
      ),
    ).rejects.toThrow();

    await compressExecutor({
      directory: path.join(workspaceRoot, 'dist', 'apps', 'ui', 'browser'),
      extensions: ['.html'],
    });

    logSpy.mockClear();
    await compressExecutor(
      {
        directory: 'dist/apps/ui/browser',
        extensions: ['.html'],
        skipUpToDate: true,
      },
      { root: workspaceRoot },
    );
    expect(logSpy).toHaveBeenCalledWith(
      'Generated 0 compressed and 0 image files. (2 up-to-date)',
    );

    logSpy.mockRestore();
  });
});

describe('Point 1 & Point 2 advanced capabilities', () => {
  let directory: string;

  beforeEach(async () => {
    directory = await fs.mkdtemp(
      path.join(os.tmpdir(), 'esbuild-compressor-v3-'),
    );
  });

  afterEach(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });

  test('validates invalid option shapes and extension formats fail-closed', async () => {
    expect(() =>
      resolveCompressionConfig({
        extensions: ['js'],
      }),
    ).toThrow(/each extension must start with "\."/);
    expect(() =>
      resolveCompressionConfig({
        extensions: '.js' as unknown as string[],
      }),
    ).toThrow(TypeError);
    expect(() =>
      resolveCompressionConfig({
        imageExtensions: ['png'],
      }),
    ).toThrow(/imageExtensions contains invalid extension/);
    expect(() =>
      resolveCompressionConfig({
        gzip: 'true' as unknown as boolean,
      }),
    ).toThrow(/gzip must be a boolean/);
    expect(() =>
      resolveCompressionConfig({
        skipFilesPattern: 123 as unknown as string,
      }),
    ).toThrow(/skipFilesPattern must be a string or RegExp/);
    expect(() =>
      resolveCompressionConfig({
        filter: 'not-a-fn' as unknown as (p: string) => boolean,
      }),
    ).toThrow(/filter must be a function/);

    await expect(compressDirectory({ directory: '' })).rejects.toThrow(
      /directory must be a non-empty string/,
    );
    await expect(
      compressDirectory({
        directory,
        dryRun: 'yes' as unknown as boolean,
      }),
    ).rejects.toThrow(/dryRun must be a boolean/);
    await expect(
      compressDirectory({
        directory,
        skipUpToDate: 1 as unknown as boolean,
      }),
    ).rejects.toThrow(/skipUpToDate must be a boolean/);
    await expect(
      compressDirectory({
        directory,
        followSymlinks: 1 as unknown as boolean,
      }),
    ).rejects.toThrow(/followSymlinks must be a boolean/);
    await expect(
      compressDirectory({ directory: path.join(directory, 'missing-dir') }),
    ).rejects.toThrow(/Compression directory does not exist/);

    const filePath = path.join(directory, 'not-a-dir.js');
    await fs.writeFile(filePath, 'console.log(1);');
    await expect(compressDirectory({ directory: filePath })).rejects.toThrow(
      /Compression path is not a directory/,
    );
  });

  test('supports RegExp skipFilesPattern (including global flag) and custom filter predicate with rich stats', async () => {
    const repetitive = 'export const msg = "hello compression";\n'.repeat(25);
    await Promise.all([
      fs.writeFile(path.join(directory, 'keep.js'), repetitive),
      fs.writeFile(path.join(directory, 'skip-a.js'), repetitive),
      fs.writeFile(path.join(directory, 'skip-b.js'), repetitive),
      fs.writeFile(path.join(directory, 'filtered-out.js'), repetitive),
      fs.writeFile(path.join(directory, 'notes.md'), '# ignored extension'),
    ]);

    const result = await compressDirectory({
      directory,
      extensions: ['.js'],
      skipFilesPattern: /skip-.*\.js$/gi,
      filter: (relativePath) => !relativePath.startsWith('filtered-out'),
    });

    expect(result.compressedFiles).toEqual([
      path.join(directory, 'keep.js.gz'),
      path.join(directory, 'keep.js.br'),
    ]);
    expect(result.skippedFiles).toHaveLength(3);
    expect(result.entries).toHaveLength(2);
    expect(result.stats.scannedFiles).toBe(5);
    expect(result.stats.skippedFiles).toBe(3);
    expect(result.stats.upToDateOutputs).toBe(0);
    expect(result.stats.totalOriginalBytes).toBe(
      Buffer.byteLength(repetitive) * 2,
    );
    expect(result.stats.totalOutputBytes).toBeLessThan(
      result.stats.totalOriginalBytes,
    );
    expect(result.stats.savedBytes).toBe(
      result.stats.totalOriginalBytes - result.stats.totalOutputBytes,
    );
  });

  test('applies skipIfLarger to AVIF/WebP image conversion in buffer and directory modes', async () => {
    const tinyPngPath = path.join(directory, 'tiny.png');
    await sharp({
      create: {
        width: 1,
        height: 1,
        channels: 3,
        background: '#123456',
      },
    })
      .png({ compressionLevel: 9 })
      .toFile(tinyPngPath);

    const pngBytes = await fs.readFile(tinyPngPath);
    const avifBytes = await sharp(pngBytes).avif({ quality: 100 }).toBuffer();

    // Ensure our test fixture truly produces an AVIF larger than the tiny 1x1 PNG.
    expect(avifBytes.byteLength).toBeGreaterThanOrEqual(pngBytes.byteLength);

    const bufferVariants = await convertImageBuffer(
      pngBytes,
      { avif: { quality: 100 } },
      { skipIfLarger: true },
    );
    expect(bufferVariants).toEqual([]);

    const dirResult = await compressDirectory({
      directory,
      skipIfLarger: true,
      imageFormats: { avif: { quality: 100 } },
    });
    expect(dirResult.imageFiles).toEqual([]);
    await expect(
      fs.access(path.join(directory, 'tiny.avif')),
    ).rejects.toThrow();
  });

  test('supports skipUpToDate incrementally for text and images', async () => {
    const jsPath = path.join(directory, 'app.js');
    const pngPath = path.join(directory, 'logo.png');
    await Promise.all([
      fs.writeFile(jsPath, 'console.log("incremental");\n'.repeat(10)),
      createTestPng(pngPath),
    ]);

    const first = await compressDirectory({
      directory,
      extensions: ['.js'],
      imageFormats: { avif: { quality: 50 } },
      skipUpToDate: true,
    });
    expect(first.compressedFiles).toHaveLength(2);
    expect(first.imageFiles).toHaveLength(1);
    expect(first.stats.upToDateOutputs).toBe(0);

    const second = await compressDirectory({
      directory,
      extensions: ['.js'],
      imageFormats: { avif: { quality: 50 } },
      skipUpToDate: true,
    });
    expect(second.compressedFiles).toEqual([]);
    expect(second.imageFiles).toEqual([]);
    expect(second.stats.upToDateOutputs).toBe(3);

    // Enabling a new format (zstd + webp) only generates the missing variants.
    const third = await compressDirectory({
      directory,
      extensions: ['.js'],
      zstd: true,
      imageFormats: { avif: { quality: 50 }, webp: { quality: 75 } },
      skipUpToDate: true,
    });
    expect(third.compressedFiles).toEqual([`${jsPath}.zst`]);
    expect(third.imageFiles).toEqual([path.join(directory, 'logo.webp')]);
    expect(third.stats.upToDateOutputs).toBe(3);

    // Touch source mtime forward to force regeneration.
    const future = new Date(Date.now() + 10_000);
    await fs.utimes(jsPath, future, future);
    const fourth = await compressDirectory({
      directory,
      extensions: ['.js'],
      skipUpToDate: true,
    });
    expect(fourth.compressedFiles).toHaveLength(2);
    expect(fourth.stats.upToDateOutputs).toBe(0);
  });

  test('supports dryRun without writing any files to disk', async () => {
    await Promise.all([
      fs.writeFile(
        path.join(directory, 'dry.js'),
        'console.log("dry");\n'.repeat(10),
      ),
      createTestPng(path.join(directory, 'dry.png')),
    ]);

    const result = await compressDirectory({
      directory,
      extensions: ['.js'],
      imageFormats: { avif: { quality: 50 }, webp: { quality: 75 } },
      dryRun: true,
    });

    expect(result.compressedFiles).toHaveLength(2);
    expect(result.imageFiles).toHaveLength(2);
    expect(result.entries).toHaveLength(4);
    await expect(
      fs.access(path.join(directory, 'dry.js.gz')),
    ).rejects.toThrow();
    await expect(fs.access(path.join(directory, 'dry.avif'))).rejects.toThrow();
  });

  test('honors AbortSignal cancellation', async () => {
    await fs.writeFile(path.join(directory, 'abort.js'), 'console.log(1);');
    const controller = new AbortController();
    controller.abort();

    await expect(
      compressDirectory({
        directory,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    const customController = new AbortController();
    customController.abort(new Error('custom-cancel'));
    await expect(
      compressDirectory({
        directory,
        signal: customController.signal,
      }),
    ).rejects.toThrow('custom-cancel');
  });

  test('follows symlinks when followSymlinks is true and guards against cycles', async () => {
    const externalDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'esbuild-compressor-sym-'),
    );
    try {
      const targetSubDir = path.join(externalDir, 'linked-sub');
      await fs.mkdir(targetSubDir);
      await fs.writeFile(
        path.join(targetSubDir, 'linked.js'),
        'console.log("linked");',
      );

      let symlinkCreated = false;
      try {
        await fs.symlink(
          targetSubDir,
          path.join(directory, 'linked-dir'),
          process.platform === 'win32' ? 'junction' : 'dir',
        );
        // Create a cycle back to root directory.
        await fs.symlink(
          directory,
          path.join(targetSubDir, 'loop-back'),
          process.platform === 'win32' ? 'junction' : 'dir',
        );
        symlinkCreated = true;
      } catch {
        symlinkCreated = false;
      }

      if (!symlinkCreated) {
        return;
      }

      const skippedByDefault = await compressDirectory({
        directory,
        extensions: ['.js'],
      });
      expect(skippedByDefault.compressedFiles).toEqual([]);

      const followed = await compressDirectory({
        directory,
        extensions: ['.js'],
        followSymlinks: true,
      });
      expect(followed.compressedFiles).toHaveLength(2);
      expect(followed.compressedFiles[0]).toContain('linked.js.gz');
    } finally {
      await fs.rm(externalDir, { recursive: true, force: true });
    }
  });

  test('CLI supports .mjs ESM configs, .json configs with $schema, auto-discovery, and validation', async () => {
    const outDir = path.join(directory, 'dist');
    await fs.mkdir(outDir);
    await fs.writeFile(
      path.join(outDir, 'app.js'),
      'console.log("esm");\n'.repeat(20),
    );

    // 1. .mjs ESM config
    const mjsConfig = path.join(directory, 'compress.config.mjs');
    await fs.writeFile(
      mjsConfig,
      `export default { directory: ${JSON.stringify(outDir)}, extensions: ['.js'], brotli: false };`,
    );

    const mjsLogs: string[] = [];
    const importedSpecifiers: string[] = [];
    await runCli(['--config', mjsConfig, '--dry-run', '--verbose'], {
      cwd: directory,
      log: (msg) => mjsLogs.push(msg),
      importModule: async (specifier) => {
        importedSpecifiers.push(specifier);
        return {
          default: { directory: outDir, extensions: ['.js'], brotli: false },
        };
      },
    });
    expect(importedSpecifiers[0]).toMatch(/^file:\/\/.*compress\.config\.mjs$/);
    expect(mjsLogs.some((line) => line.includes('[dry-run] app.js.gz'))).toBe(
      true,
    );
    expect(
      mjsLogs.some((line) =>
        line.includes(
          '[dry-run] Would generate 1 compressed and 0 image files.',
        ),
      ),
    ).toBe(true);

    // 2. Auto-discovered esbuild-compressor.config.json with $schema + --json output
    const jsonConfig = path.join(directory, 'esbuild-compressor.config.json');
    await fs.writeFile(
      jsonConfig,
      JSON.stringify({
        $schema: './schema.json',
        directory: 'dist',
        extensions: ['.js'],
      }),
    );

    const jsonLogs: string[] = [];
    await runCli(['--json'], {
      cwd: directory,
      log: (msg) => jsonLogs.push(msg),
    });
    expect(jsonLogs).toHaveLength(1);
    const parsed = JSON.parse(jsonLogs[0]);
    expect(parsed.dryRun).toBe(false);
    expect(parsed.compressedFiles).toHaveLength(2);
    expect(parsed.stats.savedBytes).toBeGreaterThan(0);

    // 3. --quiet + --skip-up-to-date emits nothing
    const quietLogs: string[] = [];
    await runCli(['--quiet', '--skip-up-to-date'], {
      cwd: directory,
      log: (msg) => quietLogs.push(msg),
    });
    expect(quietLogs).toEqual([]);

    // 4. Config validation errors & flag conflicts
    expect(() => validateConfigObject([], 'test.json')).toThrow(TypeError);
    expect(() =>
      validateConfigObject({ directory: 'dist', zstdOption: {} }, 'test.json'),
    ).toThrow(/Unknown configuration option\(s\).*zstdOption/);
    await expect(
      loadConfigFile(path.join(directory, 'missing.config.json')),
    ).rejects.toThrow(/Configuration file not found/);
    expect(() => parseCliArgs(['--quiet', '--verbose'])).toThrow(
      /Cannot combine --quiet/,
    );
    expect(() => parseCliArgs(['--verbose', '--json'])).toThrow(
      /Cannot combine --verbose with --json/,
    );
  });
});
