import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SEMVER_TAG_PATTERN =
  /^v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?)$/;

export const DEFAULT_MANIFEST_PATHS = [
  'package.json',
  'libs/esbuild-compressor/package.json',
];

export function parseReleaseTag(tag) {
  if (typeof tag !== 'string') {
    throw new TypeError('Release tag must be a string.');
  }

  const match = SEMVER_TAG_PATTERN.exec(tag.trim());
  if (!match) {
    throw new Error(
      `Invalid release tag "${tag}": expected a SemVer tag such as v3.0.0 or v3.0.0-rc.1.`,
    );
  }

  return match[1];
}

export function setReleaseVersion(
  tag,
  manifestPaths = DEFAULT_MANIFEST_PATHS,
  cwd = process.cwd(),
) {
  const version = parseReleaseTag(tag);
  const updatedFiles = [];

  for (const manifestPath of manifestPaths) {
    const absolutePath = resolve(cwd, manifestPath);
    const pkg = JSON.parse(readFileSync(absolutePath, 'utf8'));
    const previousVersion = pkg.version;

    if (previousVersion !== version) {
      pkg.version = version;
      writeFileSync(absolutePath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
      updatedFiles.push(absolutePath);
      console.log(
        `Updated ${manifestPath} version: ${previousVersion} -> ${version}`,
      );
    } else {
      console.log(`Version already ${version} in ${manifestPath}`);
    }
  }

  return { version, updatedFiles };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [tag, ...manifestPaths] = process.argv.slice(2);
  if (!tag) {
    throw new Error(
      'Usage: node tools/scripts/set-release-version.mjs <vX.Y.Z> [manifestPath...]',
    );
  }
  setReleaseVersion(
    tag,
    manifestPaths.length > 0 ? manifestPaths : DEFAULT_MANIFEST_PATHS,
  );
}
