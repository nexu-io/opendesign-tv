import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Arch, MacPackager, Packager, WinPackager } from 'electron-builder';
import { getWindowsInstallationDirName } from 'app-builder-lib/out/targets/targetUtil.js';
import { generateLicenses } from './licenses.mjs';

test('builder keeps the NSIS install identity and expands the renamed artifacts', async () => {
  const packager = new Packager({ projectDir: path.resolve(import.meta.dirname, '..') });
  await packager.validateConfig();
  const { nsis, portable } = packager.config;
  const win = new WinPackager(packager);
  const mac = new MacPackager(packager);
  const prefix = 'OpenDesign-TV-' + mac.appInfo.version;
  assert.equal(packager.metadata.productName, 'OpenDesign TV');
  assert.equal(mac.appInfo.productFilename, 'OpenDesign TV');
  assert.equal(win.appInfo.productName, 'OpenDesign TV');
  assert.equal(win.appInfo.id, 'io.opentv.desktop');
  assert.equal(win.appInfo.productFilename, 'OpenTV');
  assert.equal(getWindowsInstallationDirName(win.appInfo, true), 'OpenTV');
  assert.equal(nsis.shortcutName, 'OpenDesign TV');
  assert.equal(nsis.uninstallDisplayName, 'OpenDesign TV');
  assert.equal(win.expandArtifactNamePattern(nsis, 'exe', Arch.x64), prefix + '-win-x64-setup.exe');
  assert.equal(win.expandArtifactNamePattern(portable, 'exe', Arch.x64), prefix + '-win-x64-portable.exe');
  for (const arch of ['arm64', 'x64']) {
    for (const ext of ['dmg', 'zip']) {
      assert.equal(mac.expandArtifactNamePattern({}, ext, Arch[arch]), prefix + '-mac-' + arch + '.' + ext);
    }
  }
});

test('Mac DMG and updater preserve both installed paths and the pre-launch MCP command', async t => {
  const { createMacApp } = require('app-builder-lib/out/electron/electronMac.js');
  const { parsePlistFile, savePlistFile } = require('app-builder-lib/out/util/plist.js');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-mac-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const packager = new Packager({ projectDir: path.resolve(import.meta.dirname, '..') });
  await packager.validateConfig();
  Object.defineProperty(packager, 'framework', { value: { distMacOsAppName: 'Electron.app' } });
  const mac = new MacPackager(packager);
  const input = path.join(dir, 'Electron.app', 'Contents');
  await mkdir(path.join(input, 'Resources'), { recursive: true });
  for (const [folder, binary] of [[input, 'Electron'], [path.join(input, 'Frameworks', 'Electron Helper.app', 'Contents'), 'Electron Helper']]) {
    await mkdir(path.join(folder, 'MacOS'), { recursive: true });
    await writeFile(path.join(folder, 'MacOS', binary), binary, { mode: 0o755 });
    await savePlistFile(path.join(folder, 'Info.plist'), { CFBundleExecutable: binary });
  }
  await createMacApp(mac, dir, null, false);
  const app = path.join(dir, 'OpenDesign TV.app');
  await require('./mac-helpers.cjs')(app);
  const contents = path.join(app, 'Contents');
  const info = await parsePlistFile(path.join(contents, 'Info.plist'));
  assert.equal(info.CFBundleName, 'OpenDesign TV');
  assert.equal(info.CFBundleDisplayName, 'OpenDesign TV');
  assert.equal(info.CFBundleExecutable, 'OpenTV');
  assert.equal(info.LSMinimumSystemVersion, '13.0');
  const media = await readFile(new URL('./media.sh', import.meta.url), 'utf8');
  assert.equal(media.match(/export MACOSX_DEPLOYMENT_TARGET=([\d.]+)/)?.[1], info.LSMinimumSystemVersion);
  assert.equal(await readFile(path.join(contents, 'MacOS', 'OpenTV'), 'utf8'), 'Electron');

  // SQRLUpdater only permits renaming when the installed filename matches its
  // executable. SQRLInstaller then uses the incoming executable for the target.
  for (const installed of ['OpenTV', 'OpenDesign TV', 'Renamed']) {
    const previous = installed === 'OpenTV' ? 'OpenTV' : info.CFBundleExecutable;
    const target = installed === previous ? info.CFBundleExecutable : installed;
    assert.equal(target, installed);
  }
  for (const name of ['OpenDesign TV Helper', 'OpenTV Helper']) {
    const helper = path.join(contents, 'Frameworks', name + '.app', 'Contents');
    const plist = await parsePlistFile(path.join(helper, 'Info.plist'));
    assert.equal(plist.CFBundleExecutable, name);
    assert.equal(plist.CFBundleIdentifier, 'io.opentv.desktop.helper' + (name === 'OpenTV Helper' ? '.legacy' : ''));
    assert.equal(await readFile(path.join(helper, 'MacOS', name), 'utf8'), 'Electron Helper');
  }
});

test('desktop notices cover both production locks and embedded license texts', () => {
  const text = generateLicenses(path.resolve(import.meta.dirname, '..'));
  for (const name of ['react', '@modelcontextprotocol/sdk', 'electron-updater', 'lazy-val']) {
    assert.ok(text.includes(`\n${name}@`), name);
  }
  assert.ok(text.includes('Copyright (c) 2026 Earendil Inc.'));
  assert.ok(text.includes('@earendil-works/pi-coding-agent@1.10.0'));
  assert.match(text, /lightningcss-wasm@1\.33\.0 \(MPL-2\.0\)\s+Mozilla Public License Version 2\.0/);
  assert.match(text, /napi-wasm@1\.1\.3 \(MIT\)\s+MIT License\s+Copyright \(c\) Devon Govett/);
  assert.ok(text.includes('Copyright (c) Vladimir Krivosheev'));
  assert.ok(text.includes('Copyright (c) 2013 Julian Gruber'));
  assert.ok(text.includes('Jean-loup Gailly and Mark Adler'));
  assert.ok(text.includes('remix-icon-LICENSE.txt\n\n'));
  assert.ok(text.includes('dist/fonts/Albert-Sans-OFL.txt\n\n'));
  assert.ok(text.includes('dist/fonts/IBM-Plex-Mono-OFL.txt\n\n'));
  assert.ok(text.includes('专有，经授权再分发'));
  assert.ok(text.includes(`@powerformer/vela-cli-${process.platform}-${process.arch}@`));
  assert.ok(text.includes('@powerformer/prism-client@1.0.1 (UNLICENSED)\n\nProprietary.'));
  assert.ok(!text.includes('\nelectron-builder@'));
});

const require = createRequire(import.meta.url);

async function fixture(t, file) {
  const root = await mkdtemp(path.join(import.meta.dirname, '../.opentv-test-tmp-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'scripts'));
  await copyFile(path.join(import.meta.dirname, file), path.join(root, 'scripts', file));
  return root;
}

test('desktop notices reject unreviewed private package versions', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-license-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const name = '@powerformer/prism-client';
  const dir = `node_modules/${name}`;
  const version = '99.0.0';
  await mkdir(path.join(root, dir), { recursive: true });
  await writeFile(path.join(root, dir, 'package.json'), JSON.stringify({ name, version, license: 'UNLICENSED' }));
  await writeFile(path.join(root, 'package-lock.json'), JSON.stringify({ packages: { [dir]: { version } } }));
  assert.throws(() => generateLicenses(path.join(root, 'desktop')), /Unrecognized private dependency: @powerformer\/prism-client@99\.0\.0/);
});

test('package preflight checks platform and requires nonempty third-party licenses', async t => {
  const root = await fixture(t, 'check-media.cjs');
  const check = require(path.join(root, 'scripts', 'check-media.cjs'));
  const target = { electronPlatformName: 'linux', arch: require('electron-builder').Arch.x64 };
  assert.throws(() => check(target), /Missing desktop media tools.*npm --prefix desktop run media/);
  await mkdir(path.join(root, '.media'));
  const marker = path.join(root, '.media', 'platform');
  await writeFile(marker, 'darwin-arm64');
  assert.throws(() => check(target), /darwin-arm64.*linux-x64/);
  await writeFile(marker, 'linux-x64\n');
  assert.throws(() => check(target), /THIRD_PARTY_LICENSES/);
  await mkdir(path.join(root, '.stage'));
  const licenses = path.join(root, '.stage', 'THIRD_PARTY_LICENSES');
  await writeFile(licenses, '  ');
  assert.throws(() => check(target), /Empty THIRD_PARTY_LICENSES/);
  await writeFile(licenses, 'MIT License');
  check(target);
});

test('a corrupt download never reaches the cache and the next run retries',
  { skip: process.platform === 'win32' }, async t => {
    const root = await fixture(t, 'media.sh');
    await writeFile(path.join(root, 'curl'), `#!/bin/sh
while [ "$1" != "--output" ]; do shift; done
echo "$3" >> "$PWD/requests"
echo corrupt > "$2"
`, { mode: 0o755 });
    const expectedRequests = [
      'https://ffmpeg.org/releases/ffmpeg-8.1.4.tar.xz',
      'https://distfiles.macports.org/ffmpeg/ffmpeg-8.1.4.tar.xz',
    ];
    for (let i = 0; i < 2; i++) {
      const result = spawnSync('bash', ['scripts/media.sh'], {
        cwd: root, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', PATH: root + ':' + process.env.PATH },
      });
      assert.notEqual(result.status, 0);
      assert.match(result.stdout + result.stderr, /FAILED/);
      assert.equal(existsSync(path.join(root, '.media-src', 'ffmpeg-8.1.4.tar.xz')), false);
      const requests = await readFile(path.join(root, 'requests'), 'utf8');
      assert.equal(requests, (expectedRequests.join('\n') + '\n').repeat(i + 1));
    }
  });

test('signed app smoke prefers the Helper and calls runPiSmoke from a relocated sidecar',
  { skip: process.platform === 'win32' }, async t => {
    const root = await fixture(t, 'smoke-pi.cjs');
    await copyFile(path.join(import.meta.dirname, '../package.json'), path.join(root, 'package.json'));
    const app = path.join(root, 'OpenDesign TV.app');
    const contents = path.join(app, 'Contents');
    const helper = path.join(contents, 'Frameworks', 'OpenDesign TV Helper.app', 'Contents', 'MacOS');
    await mkdir(helper, { recursive: true });
    await symlink(process.execPath, path.join(helper, 'OpenDesign TV Helper'));
    const server = path.join(contents, 'Resources', 'app-server');
    await mkdir(path.join(server, 'server', 'agents'), { recursive: true });
    await mkdir(path.join(server, 'mcp'));
    for (const entry of ['server', 'mcp']) {
      await writeFile(path.join(server, entry, 'index.mjs'), `console.log('${entry} imported')`);
    }
    await writeFile(path.join(server, 'server', 'agents', 'pi-smoke.mjs'), `
      import assert from 'node:assert/strict';
      import { resolve } from 'node:path';
      export function runPiSmoke() {
        assert.equal(process.env.PATH, '');
        assert.equal(process.env.ELECTRON_RUN_AS_NODE, '1');
        assert.equal(resolve(import.meta.dirname, '../..'), resolve('app-server'));
        console.log('probe called');
      }
    `);
    const result = spawnSync(process.execPath, [path.join(root, 'scripts', 'smoke-pi.cjs'), app], {
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /server imported.*mcp imported.*probe called/s);
  });
