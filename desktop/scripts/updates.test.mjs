import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { createHash } from 'node:crypto';
import { createServer, request } from 'node:http';
import { AppUpdater } from 'electron-updater/out/AppUpdater.js';
import { NsisUpdater } from 'electron-updater/out/NsisUpdater.js';
import { ElectronHttpExecutor } from 'electron-updater/out/electronHttpExecutor.js';
import { statSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';
import { createClient } from 'electron-updater/out/providerFactory.js';
import { parse } from 'yaml';
import { guardCanvasLeave } from '../src/canvasLeave.ts';
import { DesktopSidecarManager, resolveSidecarRuntimeBinary } from '../src/sidecar.ts';
import { createDesktopUpdates, createShutdown } from '../src/updates.ts';

const stable = 'https://releases.open-design.ai/opentv/desktop/stable/';

test('the sidecar uses the current Helper under either installed bundle name', () => {
  for (const bundle of ['OpenTV.app', 'OpenDesign TV.app', 'Renamed.app']) {
    const contents = path.resolve(bundle, 'Contents');
    const execPath = path.join(contents, 'MacOS', 'OpenTV');
    const helper = name => path.join(contents, 'Frameworks', name + ' Helper.app', 'Contents', 'MacOS', name + ' Helper');
    const resolve = paths => resolveSidecarRuntimeBinary({
      platform: 'darwin', execPath, env: {}, exists: candidate => paths.includes(candidate),
    });
    assert.equal(resolve([helper('OpenTV'), helper('OpenDesign TV')]), helper('OpenDesign TV'));
    assert.equal(resolve([helper('OpenTV')]), helper('OpenTV'));
  }
});

test('the packaged provider checks stable R2 feeds and resolves both Mac blockmaps', async () => {
  const { publish } = parse(await readFile(new URL('../electron-builder.yml', import.meta.url), 'utf8'));
  assert.deepEqual(publish, { provider: 'generic', url: stable, channel: 'latest', useMultipleRangeRequest: false });
  const zip = version => `${version}/OpenDesign-TV-${version}-mac-arm64.zip`;
  for (const [platform, manifest] of [['win32', 'latest.yml'], ['darwin', 'latest-mac.yml']]) {
    const provider = createClient(publish, {}, {
      platform,
      executor: {
        async request({ protocol, hostname, path }) {
          assert.equal(protocol + '//' + hostname + path, stable + manifest);
          const url = platform === 'darwin' ? zip('0.1.0') : '0.1.0/OpenDesign-TV-0.1.0-win-x64-setup.exe';
          return JSON.stringify({ version: '0.1.0', files: [{ url, sha512: 'digest' }] });
        },
      },
    });
    const info = await provider.getLatestVersion();
    if (platform === 'darwin') {
      const [file] = provider.resolveFiles(info);
      assert.equal(file.url.href, stable + zip('0.1.0'));
      assert.equal(provider.isUseMultipleRangeRequest, false);
      const maps = await provider.getBlockMapFiles(file.url, '0.0.9', info.version);
      assert.deepEqual(maps.map(url => url.href), ['0.0.9', '0.1.0'].map(v => stable + zip(v) + '.blockmap'));
    }
  }
});

test('signed Mac updates enforce the Darwin minimum before downloading either ZIP', async t => {
  const version = '0.1.3';
  const sha512 = createHash('sha512').update('offline Mac ZIP').digest('base64');
  const files = ['x64', 'arm64'].map(arch => ({
    url: `${version}/OpenDesign-TV-${version}-mac-${arch}.zip`, sha512,
  }));
  const info = { version, minimumSystemVersion: '22.0.0', files };
  for (const [darwin, supported] of [['21.6.0', false], ['22.0.0', true], ['25.1.0', true]]) {
    await t.test(`Darwin ${darwin}`, async t => {
      t.mock.method(os, 'release', () => darwin);
      // MacUpdater inherits the version check from AppUpdater. Keep it and the
      // desktop metadata guard, replacing network and Squirrel with local fakes.
      const updater = new AppUpdater(null, { isPackaged: true, version: '0.1.1' });
      updater.logger = null;
      const nativeMacUpdater = new EventEmitter();
      t.mock.method(updater, 'getUpdateInfoAndProvider', async () => ({ info }));
      const download = t.mock.method(updater, 'downloadUpdate', async () => {
        updater.emit('update-downloaded');
        nativeMacUpdater.emit('update-downloaded');
        return ['update.zip'];
      });
      const notices = [];
      const updates = createDesktopUpdates({
        packaged: true, platform: 'darwin', signed: async () => true, nativeMacUpdater,
        load: async () => updater,
        notify: async notice => { notices.push(notice); },
        confirmRestart: async target => { notices.push(target); return false; },
      });
      await updates.check('manual');
      assert.deepEqual(notices, [supported ? version : 'current']);
      assert.equal(download.mock.callCount(), supported ? 1 : 0);
      assert.throws(() => updater.isUpdateSupported({ ...info, files: [] }), /Invalid desktop update metadata/);
    });
  }
});

async function nsisFixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-nsis-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const appUpdateConfigPath = path.join(dir, 'app-update.yml');
  const { publish, nsis } = parse(await readFile(new URL('../electron-builder.yml', import.meta.url), 'utf8'));
  assert.equal(nsis.perMachine, false);
  await writeFile(appUpdateConfigPath, JSON.stringify({ ...publish, updaterCacheDirName: 'cache' }));
  const contents = Buffer.from('offline installer fixture');
  const url = '1.2.3/OpenDesign-TV-1.2.3-win-x64-setup.exe';
  const sha512 = createHash('sha512').update(contents).digest('base64');
  let feed = { version: '1.2.3', files: [{ url, sha512 }] };
  let quit;
  let restart;
  const checks = [];
  const calls = [];
  const updater = new NsisUpdater(null, {
    isPackaged: true, version: '1.2.2', appUpdateConfigPath, userDataPath: dir, baseCachePath: dir,
    whenReady: async () => {}, onQuit: fn => { quit = fn; },
  });
  updater.logger = null;
  updater.disableDifferentialDownload = true;
  updater.spawnLog = async (installer, args) => { calls.push([path.basename(installer), args]); };
  // Keep the real updater, digest verification and quit handler. Redirect only
  // the network transport to loopback and capture the installer invocation.
  const server = createServer((_req, res) => res.end(contents)).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  updater.httpExecutor = Object.assign(new ElectronHttpExecutor(), {
    async request() { checks.push(feed.version); return JSON.stringify(feed); },
    createRequest(options, callback) {
      calls.push(options.protocol + '//' + options.hostname + options.path);
      return request({ hostname: '127.0.0.1', port: server.address().port }, callback);
    },
  });
  const events = [];
  const updates = createDesktopUpdates({
    report: event => events.push(event),
    packaged: true, platform: 'win32', env: {}, load: async () => updater,
    notify: async notice => { calls.push(notice); },
    showReady(v, click, shown) { shown(); calls.push('ready ' + v); restart = click; },
    restartAndInstall: async () => { calls.push('restart'); },
    confirmRestart: async v => { calls.push('confirm ' + v); return false; },
  });
  return {
    url, sha512, calls, checks, updates, updater, events,
    publish(file, version = '1.2.3') { feed = { version, files: [file] }; },
    get quit() { return quit; },
    click() { restart(); },
  };
}

test('NSIS checks the stable artifact and its SHA-512 before arming silent install on quit', async t => {
  const fixture = await nsisFixture(t);
  const { url, sha512, updates, calls, publish } = fixture;
  for (const file of [{ url }, { url, sha512, isAdminRightsRequired: true }, { url: 'https://example.invalid/setup.exe', sha512 }]) {
    publish(file);
    await updates.check('manual');
    assert.deepEqual(calls.splice(0), ['failed']);
  }
  publish({ url, sha512: Buffer.alloc(64).toString('base64') });
  await updates.check('manual');
  assert.deepEqual(calls.splice(0), [stable + url, 'download']);
  assert.equal(fixture.quit, undefined);
  assert.equal(fixture.events.at(-1).error_category, 'checksum');
  publish({ url, sha512 });
  await updates.check('scheduled');
  assert.deepEqual(calls.splice(0), [stable + url, 'ready 1.2.3']);
  fixture.quit(0);
  assert.deepEqual(calls, [[path.basename(url), ['--updated', '/S']]]);
});

test('NSIS treats a rollback to the original OpenTV feed as current without accepting other legacy names', async t => {
  const { publish, sha512, updates, calls } = await nsisFixture(t);
  publish({ url: '0.1.0/OpenTV-0.1.0-win-x64-setup.exe', sha512 }, '0.1.0');
  await updates.check('manual');
  assert.deepEqual(calls.splice(0), ['current']);
  publish({ url: '1.2.3/OpenTV-1.2.3-win-x64-setup.exe', sha512 });
  await updates.check('manual');
  assert.deepEqual(calls, ['failed']);
});

test('NSIS retains the verified installer and its notification when a broken newer build appears', async t => {
  const fixture = await nsisFixture(t);
  const { updates, updater, url, calls, checks, publish } = fixture;
  await updates.check('startup');
  assert.deepEqual(calls.splice(0), [stable + url, 'ready 1.2.3']);
  const original = updater.installerPath;
  publish({ url: '1.2.4/OpenDesign-TV-1.2.4-win-x64-setup.exe', sha512: Buffer.alloc(64).toString('base64') }, '1.2.4');
  await updates.check('scheduled');
  assert.deepEqual(checks, ['1.2.3', '1.2.4']);
  assert.equal(updater.installerPath, original);
  assert.deepEqual(fixture.events.at(-1), {
    type: 'check_finished', trigger: 'scheduled', metadata_only: true, outcome: 'available', target: '1.2.4',
  });
  assert.equal(fixture.events.filter(e => e.type === 'download_finished').length, 1);
  assert.deepEqual(await readFile(original, 'utf8'), 'offline installer fixture');
  await updates.check('manual');
  fixture.click();
  assert.deepEqual(calls.splice(0), ['confirm 1.2.3', 'restart']);
  fixture.quit(0);
  assert.deepEqual(calls, [[path.basename(url), ['--updated', '/S']]]);
});

test('a rejected sidecar stop disarms the real NSIS exit hook before quitting', async t => {
  const fixture = await nsisFixture(t);
  const { updates, updater, calls } = fixture;
  await updates.check('startup');
  assert.equal(typeof fixture.quit, 'function');
  calls.length = 0;
  const shutdown = createShutdown(
    async () => { throw new Error('sidecar still running'); },
    () => { calls.push('quit'); fixture.quit(0); },
    () => calls.push('error'),
  );
  await shutdown.restartAndInstall(updater);
  assert.deepEqual(calls, ['error', 'quit']);
  assert.equal(updater.autoInstallOnAppQuit, false);
});

test('normal quit records only the pinned installer, including late errors from the quit hook', async t => {
  const fixture = await nsisFixture(t);
  const { updates, updater, events, publish } = fixture;
  await updates.check('startup');
  publish({ url: '1.2.4/OpenDesign-TV-1.2.4-win-x64-setup.exe', sha512: Buffer.alloc(64).toString('base64') }, '1.2.4');
  await updates.check('scheduled');
  const shutdown = createShutdown(async () => {}, () => {
    assert.deepEqual(events.at(-1), { type: 'install_started', mode: 'quit', target: '1.2.3' });
    fixture.quit(0);
    updater.emit('error', new Error('ENOSPC /Users/alice'));
  }, assert.fail, { staged: () => updates.staged, report: e => events.push(e), flush: async () => {} });
  await shutdown.quit();
  await shutdown.quit();
  assert.deepEqual(events.filter(e => e.type.startsWith('install_')), [
    { type: 'install_started', target: '1.2.3', mode: 'quit' },
    { type: 'install_finished', target: '1.2.3', mode: 'quit', outcome: 'failure', error_category: 'disk' },
  ]);
});

async function simulate({ report, mode, error, packaged = true, platform = 'linux', env = { APPIMAGE: '/tmp/OpenTV' },
  click = false, manual = false, available = true, signed = true, choice = 'open', accept = true, failure, version = '1.2.3', userData }) {
  const calls = [];
  const nativeMacUpdater = new EventEmitter();
  const updater = Object.assign(new EventEmitter(), {
    logger: { info() {}, warn() {}, error() {} },
    setFeedURL(url) { assert.equal(url, stable); },
    autoDownload: true,
    autoInstallOnAppQuit: true,
    async downloadUpdate() {
      calls.push('download');
      if (mode) this.logger.info('Differential download: https://invalid.test?user=private');
      if (mode === 'fallback') this.logger.error('Cannot download differentially, fallback to full download: private');
      if (failure === 'download') throw error ?? new Error('offline');
      this.emit('update-downloaded');
      if (platform === 'darwin') {
        if (failure === 'native') nativeMacUpdater.emit('error', new Error('invalid signature'));
        else nativeMacUpdater.emit('update-downloaded');
      }
      return ['installer'];
    },
    async checkForUpdates() {
      calls.push('check');
      if (failure === 'disabled') return null;
      if (failure === 'check') {
        this.emit('error', new Error('404'));
        throw error ?? new Error('404');
      }
      return {
        isUpdateAvailable: available,
        updateInfo: { version, releaseUrl: 'https://example.invalid/download' },
        downloadPromise: available && this.autoDownload ? this.downloadUpdate() : null,
      };
    },
    quitAndInstall(silent, relaunch) {
      assert.equal(silent, true);
      assert.equal(relaunch, true);
      calls.push('install');
      if (failure === 'install') throw new Error('install failed');
      if (failure === 'async') setImmediate(() => this.emit('error', new Error('install failed')));
      if (failure === 'both') {
        this.emit('error', new Error('install failed'));
        throw new Error('install failed');
      }
    },
  });
  const shutdown = createShutdown(
    async () => {
      calls.push('shutdown');
      await new Promise(resolve => setImmediate(resolve));
      if (failure === 'stop') throw new Error('sidecar not stopped');
      calls.push('stopped');
    },
    () => calls.push('quit'),
    () => calls.push('show error'),
    report && { report, staged: () => updates.staged, flush: async () => {} },
  );
  const updates = createDesktopUpdates({
    packaged, platform, env, userData, nativeMacUpdater, report,
    showReady(v, restart, shown, failed) {
      if (failure === 'notification') return failed();
      shown();
      calls.push('ready ' + v);
      if (click) { restart(); restart(); }
    },
    notify: async notice => { calls.push('notice ' + notice); },
    signed: async () => signed,
    load: async () => { calls.push('load'); return updater; },
    promptRelease: async (v, shown) => { shown(); calls.push('prompt ' + v); return choice; },
    openExternal: async url => { calls.push(url); if (failure === 'open') throw error; },
    confirmRestart: async (v, shown) => { shown(); calls.push('confirm ' + v); return accept; },
    restartAndInstall: shutdown.restartAndInstall,
  });
  await updates.check(manual ? 'manual' : 'startup');
  await new Promise(resolve => setImmediate(resolve));
  if (calls.includes('check')) {
    const automatic = platform === 'darwin' || (platform === 'win32' && !env.PORTABLE_EXECUTABLE_FILE);
    assert.equal(updater.autoDownload, automatic);
    assert.equal(updater.autoInstallOnAppQuit, automatic && !calls.includes('show error'));
  }
  return calls;
}

test('update telemetry distinguishes differential, full fallback, choices and install failures', async t => {
  const userData = await mkdtemp(path.join(os.tmpdir(), 'opentv-events-'));
  t.after(() => rm(userData, { recursive: true, force: true }));
  const events = async options => {
    const list = [];
    await simulate({ userData, platform: 'darwin', report: event => list.push(event), ...options });
    assert.doesNotMatch(JSON.stringify(list), /private|https:|alice|@|installer/);
    return list;
  };
  for (const mode of [undefined, 'delta', 'fallback']) {
    const list = await events({ mode, click: true });
    assert.deepEqual(list.map(e => e.type), [
      'check_started', 'check_finished', 'download_finished', 'prompt_shown', 'prompt_choice', 'install_started',
    ]);
    assert.equal(list[1].outcome, 'available');
    assert.equal(list[2].outcome, 'success');
    assert.ok(Number.isInteger(list[2].duration_ms) && list[2].duration_ms >= 0);
    assert.equal(list[2].differential, mode === 'delta');
    assert.equal(list[3].prompt, 'notification');
    assert.equal(list[5].mode, 'restart');
    assert.equal(list[4].choice, 'restart_install');
    assert.equal(list[5].target, '1.2.3');
  }
  assert.equal((await events({ manual: true, accept: false })).at(-1).choice, 'later');
  assert.equal((await events({ failure: 'native' })).at(-1).error_category, 'signature');
  assert.equal((await events({ failure: 'notification' })).at(-1).type, 'prompt_failed');
  for (const failure of ['install', 'async', 'both', 'stop']) {
    const list = await events({ failure, manual: true });
    assert.deepEqual(list.filter(e => e.type === 'install_finished'), [
      { type: 'install_finished', mode: 'restart', target: '1.2.3', outcome: 'failure', error_category: 'other' },
    ]);
    assert.equal(list.some(e => e.type === 'install_started'), failure !== 'stop');
  }
  for (const [choice, expected] of [['open', 'open_download'], ['later', 'later'], ['skip', 'skip_version']]) {
    const list = await events({ platform: 'linux', choice, manual: true });
    assert.deepEqual(list.map(e => e.type), ['check_started', 'check_finished', 'prompt_shown', 'prompt_choice']);
    assert.equal(list[0].trigger, 'manual');
    assert.equal(list.at(-1).choice, expected);
  }
  assert.equal((await events({ platform: 'linux' })).length, 2, 'skipped prompts have no exposure or choice');
  const open = await events({ platform: 'linux', manual: true, failure: 'open', error: new Error('/Users/alice') });
  assert.equal(open.at(-1).type, 'prompt_failed');
  assert.equal(open.at(-1).action, 'open');
  for (const [code, category] of [
    ['ECONNRESET', 'network'], ['ERR_CHECKSUM_MISMATCH', 'checksum'], ['ERR_UPDATER_INVALID_SIGNATURE', 'signature'],
    ['ENOSPC', 'disk'], ['UNKNOWN', 'other'],
  ]) {
    const error = Object.assign(new Error('alice@example.invalid /Users/alice https://invalid.test?private'), { code });
    for (const failure of ['check', 'download']) {
      const list = await events({ failure, error });
      assert.equal(list.length, failure === 'check' ? 2 : 3);
      assert.equal(list.at(-1).type, failure + '_finished');
      assert.equal(list.at(-1).outcome, 'failure');
      assert.equal(list.at(-1).error_category, category);
    }
  }
});

test('skip dev, unsigned macOS and unpacked Linux', async () => {
  for (const options of [{ packaged: false }, { platform: 'darwin', signed: false },
    { env: {} }]) {
    assert.deepEqual(await simulate(options), []);
  }
});

for (const platform of ['linux', 'win32']) {
  test(`portable ${platform} only prompts, never downloads or installs, and remembers a skipped version`, async t => {
    const userData = await mkdtemp(path.join(os.tmpdir(), 'opentv-updates-'));
    t.after(() => rm(userData, { recursive: true, force: true }));
    const options = { platform, userData, env: { APPIMAGE: 'app', PORTABLE_EXECUTABLE_FILE: 'app.exe' } };
    const checked = ['load', 'check'];
    const prompt = [...checked, 'prompt 1.2.3'];
    const installer = platform === 'win32' ? 'OpenDesign-TV-win-x64-setup.exe' : 'OpenDesign-TV-linux-x86_64.AppImage';
    assert.deepEqual(await simulate(options), [...prompt, stable + 'latest/' + installer]);
    assert.deepEqual(await simulate({ ...options, choice: 'later' }), prompt);
    assert.deepEqual(await simulate({ ...options, choice: 'skip' }), prompt);
    assert.deepEqual(await simulate(options), checked);
    assert.deepEqual(await simulate({ ...options, manual: true }), [...prompt, stable + 'latest/' + installer]);
    assert.deepEqual(await simulate(options), checked);
    assert.deepEqual(await simulate({ ...options, choice: 'later', version: '1.2.4' }),
      [...checked, 'prompt 1.2.4']);
  });
}

for (const platform of ['darwin', 'win32']) {
  test(`${platform} stages silently, restarts only on click and still offers manual restart`, async () => {
    const options = { platform };
    const ready = ['load', 'check', 'download', 'ready 1.2.3'];
    assert.deepEqual(await simulate(options), ready);
    assert.deepEqual(await simulate({ ...options, click: true }), [...ready, 'shutdown', 'stopped', 'install']);
    assert.deepEqual(await simulate({ ...options, manual: true, accept: false }),
      ['load', 'check', 'download', 'confirm 1.2.3']);
    assert.deepEqual(await simulate({ ...options, manual: true }),
      ['load', 'check', 'download', 'confirm 1.2.3', 'shutdown', 'stopped', 'install']);
  });
}

test('signed Mac waits for Squirrel readiness and sidecar shutdown before restart', async () => {
  const options = { platform: 'darwin', manual: true };
  assert.deepEqual(await simulate({ ...options, failure: 'native' }), ['load', 'check', 'download', 'notice download']);
  const ready = ['load', 'check', 'download', 'confirm 1.2.3'];
  assert.deepEqual(await simulate(options), [...ready, 'shutdown', 'stopped', 'install']);
  assert.deepEqual(await simulate({ ...options, accept: false }), ready);
  assert.deepEqual(await simulate({ ...options, failure: 'stop' }), [...ready, 'shutdown', 'show error', 'quit']);
  for (const failure of ['install', 'async', 'both']) {
    assert.deepEqual(await simulate({ ...options, failure }),
      [...ready, 'shutdown', 'stopped', 'install', 'show error', 'quit']);
  }
});

test('manual checks report the result and keep the signed Mac download and restart flow', async () => {
  const mac = { platform: 'darwin', manual: true };
  assert.deepEqual(await simulate(mac),
    ['load', 'check', 'download', 'confirm 1.2.3', 'shutdown', 'stopped', 'install']);
  assert.deepEqual(await simulate({ ...mac, failure: 'download' }), ['load', 'check', 'download', 'notice download']);
  assert.deepEqual(await simulate({ ...mac, signed: false }), ['notice unsupported']);
  assert.deepEqual(await simulate({ ...mac, packaged: false }), ['notice development']);
  for (const platform of ['darwin', 'win32', 'linux']) {
    assert.deepEqual(await simulate({ platform, available: false }), ['load', 'check']);
    assert.deepEqual(await simulate({ platform, manual: true, available: false }), ['load', 'check', 'notice current']);
    for (const failure of ['check', 'disabled']) {
      assert.deepEqual(await simulate({ platform, manual: true, failure }), ['load', 'check', 'notice failed']);
    }
  }
});

test('manual clicks join a pending check, including startup, and allow retry after the dialog', async () => {
  const calls = [];
  const result = Promise.withResolvers();
  const dialog = Promise.withResolvers();
  const updater = Object.assign(new EventEmitter(), {
    checkForUpdates() {
      calls.push('check');
      return result.promise;
    },
  });
  const updates = createDesktopUpdates({
    platform: 'win32', env: {}, packaged: true,
    load: async () => updater,
    notify: async notice => { calls.push(notice); await dialog.promise; },
  });
  const startup = updates.check('startup');
  assert.equal(updates.manual, false);
  assert.equal(updates.check('manual'), startup);
  assert.equal(updates.manual, true);
  result.resolve({ isUpdateAvailable: false });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ['check', 'current']);
  assert.equal(updates.check('manual'), startup);
  dialog.resolve();
  await startup;
  assert.equal(updates.manual, false);
  await updates.check('manual');
  assert.equal(updater.listenerCount('error'), 1);
  assert.deepEqual(calls, ['check', 'current', 'check', 'current']);
});

test('only packaged releases check at launch, every four hours and 30 seconds after resume', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const monitor = new EventEmitter();
  const interval = 4 * 60 * 60 * 1000;
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const calls = [];
  const events = [];
  const pending = Promise.withResolvers();
  const updater = Object.assign(new EventEmitter(), {
    async checkForUpdates() {
      calls.push('check');
      if (calls.length === 1) return pending.promise;
      throw new Error('offline');
    },
  });
  const options = {
    report: event => events.push(event),
    packaged: true, platform: 'win32', env: {},
    load: async () => updater,
    notify: async notice => { calls.push(notice); },
  };
  for (const disabled of [{ candidate: true }, { packaged: false }]) {
    const updates = createDesktopUpdates({ ...options, ...disabled });
    const stop = updates.start(monitor);
    assert.equal(monitor.listenerCount('resume'), 0);
    t.mock.timers.tick(interval);
    await flush();
    assert.deepEqual(calls, []);
    await updates.check('manual');
    assert.deepEqual(calls.splice(0), ['development']);
    stop();
  }
  const updates = createDesktopUpdates(options);
  const stop = updates.start(monitor);
  await flush();
  assert.deepEqual(calls, ['check']);
  t.mock.timers.tick(interval);
  monitor.emit('resume');
  t.mock.timers.tick(30_000);
  const manual = updates.check('manual');
  pending.resolve({ isUpdateAvailable: false });
  await manual;
  assert.deepEqual(calls, ['check', 'current']);
  t.mock.timers.tick(interval - 30_001);
  await flush();
  assert.equal(calls.length, 2);
  t.mock.timers.tick(1);
  await flush();
  assert.deepEqual(calls, ['check', 'current', 'check']);
  monitor.emit('resume');
  t.mock.timers.tick(29_999);
  await flush();
  assert.equal(calls.length, 3);
  t.mock.timers.tick(1);
  await flush();
  assert.deepEqual(calls, ['check', 'current', 'check', 'check']);
  monitor.emit('resume');
  stop();
  assert.equal(monitor.listenerCount('resume'), 0);
  t.mock.timers.tick(interval);
  await flush();
  assert.equal(calls.length, 4);
  assert.deepEqual(events.map(e => [e.type, e.trigger, e.outcome]), [
    ['check_started', 'startup', undefined], ['check_finished', 'startup', 'current'],
    ['check_started', 'scheduled', undefined], ['check_finished', 'scheduled', 'failure'],
    ['check_started', 'scheduled', undefined], ['check_finished', 'scheduled', 'failure'],
  ]);
});

test('later checks retain a staged Mac or NSIS update while AppImage still announces newer versions', async t => {
  const userData = await mkdtemp(path.join(os.tmpdir(), 'opentv-recheck-'));
  t.after(() => rm(userData, { recursive: true, force: true }));
  for (const platform of ['darwin', 'win32', 'linux']) {
    const prompts = [];
    const downloads = [];
    const nativeMacUpdater = new EventEmitter();
    let version = '1.2.3';
    const updater = Object.assign(new EventEmitter(), {
      async checkForUpdates() {
        return {
          isUpdateAvailable: true, updateInfo: { version },
          downloadPromise: this.autoDownload ? this.downloadUpdate() : null,
        };
      },
      async downloadUpdate() {
        downloads.push(version);
        this.emit('update-downloaded');
        nativeMacUpdater.emit('update-downloaded');
        return ['installer'];
      },
    });
    const updates = createDesktopUpdates({
      packaged: true, platform, env: { APPIMAGE: 'app' }, userData,
      signed: async () => true, load: async () => updater,
      nativeMacUpdater,
      showReady: v => prompts.push(v),
      confirmRestart: async v => { prompts.push('manual ' + v); return false; },
      promptRelease: async v => { prompts.push(v); return 'later'; },
      notify: assert.fail,
    });
    await updates.check('startup');
    await updates.check('scheduled');
    assert.deepEqual(prompts, ['1.2.3']);
    await updates.check('manual');
    const manual = platform === 'linux' ? '1.2.3' : 'manual 1.2.3';
    assert.deepEqual(prompts, ['1.2.3', manual]);
    version = '1.2.4';
    await updates.check('scheduled');
    await updates.check('scheduled');
    await updates.check('manual');
    assert.deepEqual(prompts, platform === 'linux'
      ? ['1.2.3', manual, '1.2.4', '1.2.4']
      : ['1.2.3', manual, manual]);
    assert.deepEqual(downloads, platform === 'linux' ? [] : ['1.2.3']);
  }
});

// Execute both entry points against the same in-memory Electron channels.
describe('desktop update entry points', () => {
  async function desktopFixture(t, platform, zh, notification, env = {}, locale = 'system') {
    const handlers = new Map();
    const dialogs = [];
    const actions = [];
    let updates;
    let menuCount = 0;
    let activate;
    let toast;
    let sidecarDir;
    const ipcRenderer = new EventEmitter();
    const sender = Object.assign(new EventEmitter(), {
      mainFrame: {},
      async executeJavaScript() { actions.push('save'); return true; },
      setWindowOpenHandler() {}, setVisualZoomLevelLimits() {},
      send(channel, value) { ipcRenderer.emit(channel, {}, value); },
    });
    const event = { sender, senderFrame: sender.mainFrame };
    ipcRenderer.invoke = async (channel, ...args) => handlers.get(channel)(event, ...args);
    let bridge;
    let menu;
    const home = await mkdtemp(path.join(os.tmpdir(), 'opentv-startup-'));
    t.after(() => rm(home, { recursive: true, force: true }));
    const config = path.join(home, 'config.json');
    await writeFile(config, JSON.stringify({ settings: { locale } }));
    env = { ...env, OPENTV_CONFIG_PATH: config };
    const appData = path.join(home, 'appData');
    const paths = new Map([['appData', appData], ['home', home]]);
    const profile = path.join(appData, 'OpenTV');
    // Exercise both a fresh profile and an upgrade missing Crashpad and logs.
    if (platform === 'win32') {
      await mkdir(profile, { recursive: true });
      await writeFile(path.join(profile, 'Preferences'), 'existing');
    }
    const names = [];
    const electron = {
      app: Object.assign(new EventEmitter(), {
        isPackaged: true,
        requestSingleInstanceLock() {
          assert.equal(paths.get('userData'), profile);
          assert.equal(paths.get('sessionData'), profile);
          assert.equal(paths.get('crashDumps'), path.join(profile, 'Crashpad'));
          assert.equal(paths.get('logs'), platform === 'darwin'
            ? path.join(home, 'Library', 'Logs', 'OpenTV') : path.join(profile, 'logs'));
          return true;
        },
        getLocale: () => zh ? 'zh-CN' : 'en-US', getVersion: () => '0.1.0',
        getPath(key) { assert.ok(paths.has(key), key); return paths.get(key); },
        setPath(key, value) {
          assert.ok(statSync(value).isDirectory(), key);
          paths.set(key, value);
        },
        setName(name) { names.push(name); }, setAppUserModelId() {}, whenReady: async () => {},
      }),
      BrowserWindow: class extends EventEmitter {
        static getFocusedWindow() { return null; }
        webContents = sender;
        hide() {}
        isDestroyed() { return false; }
        async loadURL() {}
      },
      autoUpdater: new EventEmitter(),
      Notification: class extends EventEmitter {
        static handleActivation(callback) { activate = callback; }
        constructor(options) {
          super();
          Object.assign(this, options, { id: 'current-toast' });
          toast = this;
        }
        static isSupported() { return notification !== 'unsupported'; }
        show() {
          actions.push('notify');
          if (notification !== 'silent') this.emit(notification);
        }
      },
      nativeTheme: {}, powerMonitor: new EventEmitter(),
      Menu: { buildFromTemplate: items => items, setApplicationMenu(items) { menu = items; menuCount++; } },
      dialog: {
        async showMessageBox(_win, options) { dialogs.push(options); return { response: 1 }; },
        async showOpenDialog(_win, options) { dialogs.push(options); return { canceled: true }; },
      },
      ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
      ipcRenderer,
      contextBridge: { exposeInMainWorld(name, value) { if (name === '__OPENTV_DESKTOP__') bridge = value; } },
    };
    const result = Promise.withResolvers();
    let checks = 0;
    const updater = Object.assign(new EventEmitter(), {
      checkForUpdates() { checks++; return result.promise; },
      quitAndInstall() { actions.push('restart'); },
    });
    const mocks = {
      electron,
      './updateTracking.ts': { createUpdateTracking: () => ({ report() {}, flush() {} }) },
      './sidecar.ts': { DesktopSidecarManager: class {
        constructor(options) { sidecarDir = options.projectsDir; }
        async stop() { actions.push('stop'); }
        async start() { return { appUrl: 'http://localhost' }; }
      } },
      './updates.ts': {
        createShutdown,
        createDesktopUpdates: options => updates = createDesktopUpdates({
          ...options, platform, env: { APPIMAGE: 'app' }, signed: async () => true, load: async () => updater,
        }),
      },
    };
    for (const entry of ['preload', 'main']) {
      const url = new URL('../src/' + entry + '.ts', import.meta.url);
      const require = createRequire(url);
      const { code } = transformSync(await readFile(url, 'utf8'), {
        loader: 'ts', format: 'cjs', platform: 'node',
        define: { 'import.meta.url': JSON.stringify(url.href), __OPENTV_TEST_BUILD__: 'false' },
      });
      runInNewContext(code, {
        module: {}, require: id => mocks[id] ?? require(id), process: { platform, versions: {}, env, argv: [] }, URL,
      });
    }
    await new Promise(resolve => setImmediate(resolve));
    if (platform === 'win32') assert.equal(await readFile(path.join(profile, 'Preferences'), 'utf8'), 'existing');
    assert.deepEqual(names, platform === 'win32' ? ['OpenDesign TV'] : ['OpenTV', 'OpenDesign TV']);
    t.after(() => electron.app.emit('will-quit'));
    return {
      handlers, event, bridge, dialogs, result, updater, updates, actions, sidecarDir,
      setSystemLocale(locale) { electron.app.getLocale = () => locale; },
      get menu() { return menu; }, get menuCount() { return menuCount; },
      get toast() { return toast; }, get activate() { return activate; },
      native: electron.autoUpdater, get checks() { return checks; },
    };
  }

  test('Settings shares localized checks with the Mac and Linux menus and is the sole Windows entry', async t => {
    for (const platform of ['darwin', 'win32', 'linux']) {
      const zh = platform !== 'win32';
      const fixture = await desktopFixture(t, platform, zh);
      const { handlers, event, bridge, menu, dialogs, result } = fixture;
      assert.equal((await bridge.getAppInfo()).appVersion, '0.1.0');
      const handler = handlers.get('opentv:check-for-updates');
      assert.ok(handler);
      assert.equal(handler({ ...event, sender: {} }), undefined);
      assert.equal(handler({ ...event, senderFrame: {} }), undefined);
      if (platform === 'win32') {
        assert.ok(!menu.some(item => item.label === 'Help'));
      } else {
        const item = platform === 'darwin' ? menu[0].submenu[1] : menu.at(-1).submenu[0];
        if (platform === 'darwin') assert.equal(menu[0].submenu[0].role, 'about');
        else assert.equal(menu.at(-1).label, '帮助');
        assert.equal(item.label, '检查更新…');
        assert.ok(item.enabled);
        item.click();
      }
      const pending = bridge.checkForUpdates();
      const states = [];
      const unsubscribe = bridge.subscribeUpdateChecking(value => states.push(value));
      assert.deepEqual(states, [true]);
      result.resolve({ isUpdateAvailable: false });
      await pending;
      unsubscribe();
      assert.deepEqual(states, [true, false]);
      assert.equal(fixture.checks, 1);
      assert.equal(dialogs.length, 1);
      assert.equal(dialogs[0].message, zh ? 'OpenDesign TV 已是最新版本' : 'OpenDesign TV is up to date');
      assert.equal(dialogs[0].detail, zh ? '当前版本 0.1.0' : 'Current version: 0.1.0');
    }
  });

  test('the first menu and update dialog use the saved language on every platform', async t => {
    for (const platform of ['darwin', 'win32', 'linux']) {
      for (const [locale, systemZh, zh] of [
        ['zh-CN', false, true], ['en-US', true, false],
        ['system', true, true], ['system', false, false],
        [null, false, true], // first run matches the renderer default
      ]) {
        const fixture = await desktopFixture(t, platform, systemZh, 'show', {}, locale);
        const { menu, bridge, dialogs, result } = fixture;
        const edit = menu.find(item => item.label === (zh ? '编辑' : 'Edit'));
        assert.equal(edit.submenu.find(item => item.role === 'undo').label, zh ? '撤销' : 'Undo');
        const file = menu.find(item => item.label === (zh ? '文件' : 'File'));
        assert.equal(file.submenu[0].label, zh ? '新建项目' : 'New Project');
        if (platform === 'darwin') {
          assert.equal(menu[0].submenu[0].label, zh ? '关于 OpenDesign TV' : 'About OpenDesign TV');
          assert.equal(menu.find(item => item.role === 'windowMenu').label, zh ? '窗口' : 'Window');
        }
        if (platform !== 'win32') {
          const check = platform === 'darwin' ? menu[0].submenu[1] : menu.at(-1).submenu[0];
          assert.equal(check.label, zh ? '检查更新…' : 'Check for Updates…');
        }
        const pending = bridge.checkForUpdates();
        result.resolve({ isUpdateAvailable: false });
        await pending;
        assert.equal(dialogs[0].message, zh ? 'OpenDesign TV 已是最新版本' : 'OpenDesign TV is up to date');
        assert.equal(dialogs[0].detail, zh ? '当前版本 0.1.0' : 'Current version: 0.1.0');
        assert.equal(dialogs[0].buttons[0], zh ? '好' : 'OK');
        assert.equal(await bridge.selectFolder(), null);
        assert.equal(dialogs[1].buttonLabel, zh ? '选择文件夹' : 'Select Folder');
      }
    }
  });

  test('System refreshes the installed menu and update dialog after a live language change', async t => {
    const fixture = await desktopFixture(t, 'darwin', false);
    const { bridge, result, dialogs } = fixture;
    assert.equal(fixture.menu[0].submenu[1].label, 'Check for Updates…');
    result.resolve({ isUpdateAvailable: false });
    fixture.setSystemLocale('zh-CN');
    await bridge.setLocale('system');
    await bridge.setLocale('system');
    assert.equal(fixture.menuCount, 2);
    assert.equal(fixture.menu[0].submenu[1].label, '检查更新…');
    await bridge.checkForUpdates();
    assert.equal(dialogs[0].buttons[0], '好');

    fixture.setSystemLocale('en-US');
    await bridge.setLocale('system');
    assert.equal(fixture.menuCount, 3);
    assert.equal(fixture.menu[0].submenu[1].label, 'Check for Updates…');
    await bridge.checkForUpdates();
    assert.equal(dialogs[1].buttons[0], 'OK');
  });

  test('only the main frame can switch menus and an in-flight check uses the latest language', async t => {
    const fixture = await desktopFixture(t, 'darwin', false);
    const { handlers, event, bridge, dialogs, result } = fixture;
    const setLocale = handlers.get('opentv:set-locale');
    setLocale({ ...event, sender: {} }, 'zh-CN');
    setLocale({ ...event, senderFrame: {} }, 'zh-CN');
    await bridge.setLocale('zh-bogus');
    await bridge.setLocale('en-US');
    assert.equal(fixture.menuCount, 1);
    const pending = bridge.checkForUpdates();
    await bridge.setLocale('zh-CN');
    await bridge.setLocale('zh-CN');
    assert.equal(fixture.menuCount, 2);
    assert.equal(fixture.menu[0].submenu[1].label, '检查更新…');
    result.reject(new Error('offline'));
    await pending;
    assert.equal(dialogs[0].message, 'OpenDesign TV 检查更新失败');
    await bridge.setLocale('system');
    assert.equal(fixture.menuCount, 3);
    assert.equal(fixture.menu[0].submenu[1].label, 'Check for Updates…');
    await bridge.checkForUpdates();
    assert.equal(dialogs[1].message, 'OpenDesign TV could not check for updates');
  });

  test('release prompts, notifications and restart confirmations read the current language', async t => {
    for (const platform of ['linux', 'win32', 'darwin']) {
      const fixture = await desktopFixture(t, platform, false, 'show');
      const { bridge, result, dialogs, updater, native, updates } = fixture;
      await bridge.setLocale('zh-CN');
      if (platform === 'darwin') updater.emit('update-downloaded');
      result.resolve({ isUpdateAvailable: true, updateInfo: { version: '0.1.1' }, downloadPromise: Promise.resolve() });
      if (platform === 'darwin') native.emit('update-downloaded');
      await updates.check('startup');
      if (platform === 'linux') {
        assert.equal(dialogs[0].message, '发现新版本 OpenDesign TV 0.1.1');
        assert.equal(dialogs[0].buttons[0], '下载新版本');
        continue;
      }
      assert.equal(fixture.toast.title, 'OpenDesign TV 0.1.1 已准备好');
      if (platform === 'darwin') assert.equal(fixture.toast.actions[0].text, '立即重启');
      else assert.match(fixture.toast.toastXml, /点击此通知立即重启/);
      await bridge.checkForUpdates();
      assert.equal(dialogs[0].buttons[0], '立即重启');
      await bridge.setLocale('en-US');
      await bridge.checkForUpdates();
      assert.equal(dialogs[1].message, 'Restart to install OpenDesign TV 0.1.1?');
      if (platform === 'darwin') {
        assert.equal(fixture.menu[0].submenu[2].label, 'Restart to Install 0.1.1');
      }
    }
  });

  test('a verified Mac update adds one passive restart command even without notification permission', async t => {
    for (const notification of ['unsupported', 'silent', 'failed', 'show']) {
      const zh = notification === 'silent';
      const fixture = await desktopFixture(t, 'darwin', zh, notification);
      const { dialogs, result, updater, updates, actions, native } = fixture;
      updater.emit('update-downloaded');
      result.resolve({ isUpdateAvailable: true, updateInfo: { version: '0.1.1' }, downloadPromise: Promise.resolve() });
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(fixture.menuCount, 1, 'wait for Squirrel verification');
      native.emit('update-downloaded');
      await new Promise(resolve => setImmediate(resolve));
      await updates.check('scheduled');
      assert.equal(fixture.menuCount, 2);
      assert.equal(dialogs.length, 0);
      assert.deepEqual(actions, notification === 'unsupported' ? [] : ['notify']);
      const command = fixture.menu[0].submenu[2];
      assert.equal(command.label, zh ? '重启以安装 0.1.1' : 'Restart to Install 0.1.1');
      command.click();
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(actions.slice(-3), ['save', 'stop', 'restart']);
    }
  });

  test('Windows routes only the current Action Center click through the banner restart guard', async t => {
    for (const first of ['history', 'banner']) {
      const fixture = await desktopFixture(t, 'win32', false, 'show');
      const { result, actions, dialogs } = fixture;
      result.resolve({ isUpdateAvailable: true, updateInfo: { version: '0.1.1' }, downloadPromise: Promise.resolve() });
      await new Promise(resolve => setImmediate(resolve));
      const { toast, activate } = fixture;
      assert.match(toast.toastXml, /<audio silent="true"/);
      assert.ok(toast.toastXml.includes(toast.title) && toast.toastXml.includes(toast.body));
      const launch = toast.toastXml.match(/launch="([^"]+)"/)[1].replaceAll('&amp;', '&');
      assert.equal(launch, 'type=click&tag=' + toast.id);
      activate({ type: 'click', arguments: 'type=click&tag=stale' });
      activate({ type: 'reply', arguments: launch });
      assert.deepEqual(actions, ['notify']);
      if (first === 'history') {
        toast.emit('close', { reason: 'timedOut' });
        activate({ type: 'click', arguments: launch });
      } else {
        toast.emit('click');
      }
      assert.deepEqual(actions, ['notify', 'save']);
      // Electron can also deliver the same interaction through the other channel.
      if (first === 'history') toast.emit('click');
      else activate({ type: 'click', arguments: launch });
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(actions, ['notify', 'save', 'stop', 'restart']);
      assert.deepEqual(dialogs, []);
    }
  });

  test('the Windows project directory override only applies to launches with that environment', async t => {
    const custom = path.join(os.tmpdir(), 'custom projects');
    for (const env of [{ OPENTV_PROJECTS_DIR: custom }, {}]) {
      const { bridge, sidecarDir, result } = await desktopFixture(t, 'win32', false, 'show', env);
      result.resolve({ isUpdateAvailable: false });
      assert.equal(sidecarDir, env.OPENTV_PROJECTS_DIR ?? path.join(os.homedir(), 'OpenTVProjects'));
      assert.equal((await bridge.getAppInfo()).projectsDir, sidecarDir);
    }
  });
});

test('repeated quits wait for the same stop and allow the final quit through', async () => {
  const calls = [];
  const event = { preventDefault: () => calls.push('prevent') };
  const shutdown = createShutdown(async () => {
    calls.push('stop');
    await new Promise(resolve => setImmediate(resolve));
    calls.push('stopped');
  }, () => {
    calls.push('quit');
    shutdown.beforeQuit(event);
  }, () => assert.fail('unexpected install error'));
  shutdown.beforeQuit(event);
  shutdown.beforeQuit(event);
  assert.deepEqual(calls, ['prevent', 'stop', 'prevent']);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ['prevent', 'stop', 'prevent', 'stopped', 'quit']);
});

test('both prompts only display bounded version labels', async t => {
  const userData = await mkdtemp(path.join(os.tmpdir(), 'opentv-updates-'));
  t.after(() => rm(userData, { recursive: true, force: true }));
  for (const platform of ['linux', 'darwin']) {
    const options = { platform, userData, accept: false, choice: 'later' };
    const checked = platform === 'darwin' ? ['load', 'check', 'download'] : ['load', 'check'];
    const prompt = platform === 'darwin' ? 'ready ' : 'prompt ';
    for (const version of ['1.2.3-rc.1+build-2', '1.2.3-' + 'a'.repeat(58)]) {
      assert.deepEqual(await simulate({ ...options, version }), [...checked, prompt + version]);
    }
    for (const version of [null, '', 'Click-here', '1.2.3\nInstall now', '1.2.3-\u202eabc', '1.2.3-' + 'a'.repeat(59)]) {
      assert.deepEqual(await simulate({ ...options, version }), checked);
    }
  }
});

test('private feed and failed downloads stay silent', async () => {
  for (const platform of ['linux', 'win32', 'darwin']) {
    assert.deepEqual(await simulate({ platform, failure: 'check' }), ['load', 'check']);
  }
  assert.deepEqual(await simulate({ platform: 'darwin', failure: 'download' }), ['load', 'check', 'download']);
});

test('a broken shutdown channel falls back to SIGTERM without waiting for SIGKILL', async () => {
  for (const asyncError of [false, true]) {
    const signals = [];
    const manager = new DesktopSidecarManager({ appRoot: '/', projectsDir: '/' });
    manager.child = Object.assign(new EventEmitter(), {
      connected: true, exitCode: null,
      send(_message, callback) {
        if (asyncError) queueMicrotask(() => callback(new Error('channel closed')));
        else throw new Error('channel closed');
      },
      kill(signal) {
        signals.push(signal);
        queueMicrotask(() => this.emit('exit'));
      },
    });
    await manager.stop(100);
    assert.deepEqual(signals, ['SIGTERM']);
  }
});

function leaveFixture(flush, confirmDiscard) {
  const win = new EventEmitter();
  const web = new EventEmitter();
  let destroyed = false;
  let closed = 0;
  let shutdown = false;
  const veto = () => {
    let overridden = false;
    web.emit('will-prevent-unload', { preventDefault() { overridden = true; } });
    return overridden;
  };
  Object.assign(win, {
    webContents: Object.assign(web, { executeJavaScript: flush }),
    isDestroyed: () => destroyed,
    destroy: () => { destroyed = true; },
    close: () => {
      let cancelled = false;
      win.emit('close', { preventDefault() { cancelled = true; } });
      if (!cancelled && veto()) closed++;
    },
  });
  const leave = guardCanvasLeave(win, () => shutdown, confirmDiscard);
  return { win, web, veto, leave, closed: () => closed, shutdown() { shutdown = true; } };
}

test('native close serializes checks, respects Stay, and overrides the renderer only after discard', async () => {
  let prompts = 0;
  const f = leaveFixture(async () => false, async () => ++prompts === 2);
  f.win.close();
  f.win.close();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(prompts, 1);
  assert.equal(f.veto(), false);
  assert.equal(f.closed(), 0);
  f.win.close();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.closed(), 1);
  assert.ok(f.veto(), 'approval persists through asynchronous close events');
});

test('renderer timeout releases the guard and a confirmed fallback can destroy a stuck window', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let prompts = 0;
  const f = leaveFixture(() => new Promise(() => {}), async () => ++prompts === 2);
  for (let i = 1; i <= 2; i++) {
    f.win.close();
    t.mock.timers.tick(7500);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(prompts, i);
    assert.equal(f.win.isDestroyed(), i === 2);
  }
});

test('quit and update start shutdown only after approval, reload approval expires on load', async () => {
  for (const install of [false, true]) {
    const calls = [];
    const shutdown = createShutdown(async () => { calls.push('stop'); }, () => calls.push('quit'), assert.fail);
    let allow = false;
    const f = leaveFixture(async () => { throw new Error('renderer unavailable'); }, async () => allow);
    const proceed = () => install
      ? shutdown.restartAndInstall({ on() {}, quitAndInstall() { calls.push('install'); } })
      : shutdown.beforeQuit({ preventDefault() {} });
    await f.leave('quit', proceed);
    assert.deepEqual(calls, []);
    allow = true;
    await f.leave('quit', proceed);
    assert.deepEqual(calls, ['stop', install ? 'install' : 'quit']);
    assert.ok(f.veto());
  }
  const f = leaveFixture(async () => true, assert.fail);
  await f.leave('reload', () => assert.ok(f.veto()));
  f.web.emit('did-finish-load');
  assert.equal(f.veto(), false);
  f.shutdown();
  assert.equal(f.veto(), true);
});
