import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { parseReleaseTag, setReleaseVersion } from './set-release-version.mjs';

test('parses valid SemVer release tags', () => {
  assert.equal(parseReleaseTag('v3.0.0'), '3.0.0');
  assert.equal(parseReleaseTag('v3.1.0-rc.1'), '3.1.0-rc.1');
  assert.equal(parseReleaseTag('v0.1.2+build.42'), '0.1.2+build.42');
});

test('rejects invalid or non-SemVer tags', () => {
  assert.throws(() => parseReleaseTag('3.0.0'), /Invalid release tag/);
  assert.throws(() => parseReleaseTag('v3.0'), /Invalid release tag/);
  assert.throws(() => parseReleaseTag('v03.0.0'), /Invalid release tag/);
  assert.throws(() => parseReleaseTag('vfoo'), /Invalid release tag/);
  assert.throws(() => parseReleaseTag(123), TypeError);
});

test('updates package.json manifests from release tag', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'set-release-version-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const rootPkg = join(dir, 'package.json');
  const libPkg = join(dir, 'lib.package.json');
  writeFileSync(rootPkg, `${JSON.stringify({ name: 'root', version: '2.1.0' }, null, 2)}\n`);
  writeFileSync(libPkg, `${JSON.stringify({ name: 'lib', version: '2.1.0' }, null, 2)}\n`);

  const result = setReleaseVersion('v3.0.0', ['package.json', 'lib.package.json'], dir);
  assert.equal(result.version, '3.0.0');
  assert.equal(result.updatedFiles.length, 2);

  assert.equal(JSON.parse(readFileSync(rootPkg, 'utf8')).version, '3.0.0');
  assert.equal(JSON.parse(readFileSync(libPkg, 'utf8')).version, '3.0.0');

  // Re-running with the same tag is a no-op.
  const second = setReleaseVersion('v3.0.0', ['package.json', 'lib.package.json'], dir);
  assert.equal(second.updatedFiles.length, 0);
});
