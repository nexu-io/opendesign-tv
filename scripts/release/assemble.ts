import { createHash } from 'node:crypto';
import { copyFileSync, createReadStream, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { sha256, sums, versionOf } from './manifest.ts';

type UpdateFile = { url: string; sha512: string; size: number };
type Update = { version: string; files: UpdateFile[]; path: string; sha512: string; releaseDate: string };

async function checkUpdate(dir: string, name: string, version: string, payload: string, dmg?: string) {
  const update: Update = parse(readFileSync(join(dir, name), 'utf8'), { maxAliasCount: 0 });
  if (update.version !== version || !Array.isArray(update.files) || !Number.isFinite(Date.parse(update.releaseDate))) {
    throw new Error(`Invalid ${name} or version mismatch (expected ${version})`);
  }
  const seen = new Set<string>();
  for (const { url, sha512, size } of update.files) {
    if (typeof url !== 'string' || (url !== payload && url !== dmg) || seen.has(url)) {
      throw new Error(`Unexpected or duplicate file in ${name}: ${url}`);
    }
    seen.add(url);
    const path = join(dir, url);
    const hash = createHash('sha512');
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    if (lstatSync(path).size !== size || hash.digest('base64') !== sha512) {
      throw new Error(`Size or SHA-512 mismatch: ${url}`);
    }
  }
  const primary = update.files.find(file => file.url === payload);
  if (!primary || update.path !== primary.url || update.sha512 !== primary.sha512) {
    throw new Error(`Invalid path or SHA-512 for ${payload} in ${name}`);
  }
  return { primary, releaseDate: update.releaseDate };
}

type Options = { tag: string; prerelease: boolean; dryRun: boolean };

export async function assemble(source: string, output: string, { tag, prerelease, dryRun }: Options) {
  const version = versionOf(tag);
  if (!prerelease && version.includes('-')) throw new Error('Prerelease versions require the test channel');
  const prefix = `OpenDesign-TV-${version}-`;
  // Keep the two latest-mac.yml files in their respective artifact directories until verified.
  const mac = new Map<string, Awaited<ReturnType<typeof checkUpdate>>>();
  const assets = new Map<string, string>();
  for (const artifact of readdirSync(source)) {
    if (artifact.startsWith('test-')) throw new Error('Cannot publish a test profile artifact');
    // Candidate runs also upload UI screenshots for layout review.
    if (artifact.startsWith('ui-smoke-screenshots-')) continue;
    const dir = join(source, artifact);
    const files = new Set(readdirSync(dir));
    for (const name of files) {
      const stat = lstatSync(join(dir, name));
      if (!stat.isFile() || !stat.size) throw new Error(`Invalid or empty file: ${name}`);
    }
    const marker = 'candidate-api-env.txt';
    if (files.delete(marker)) {
      const apiEnv = readFileSync(join(dir, marker), 'utf8').trim();
      if (apiEnv !== (prerelease ? 'test' : 'prod')) throw new Error(`API environment mismatch: ${artifact}`);
    } else if (!dryRun) {
      throw new Error(`Missing ${marker} in ${artifact}. Rebuild the candidate before drafting.`);
    } else {
      console.warn(`Legacy candidate ${artifact}: API environment unavailable in dry run`);
    }

    function add(name: string) {
      if (!files.delete(name)) throw new Error(`Missing ${name} in ${artifact}`);
      if (assets.has(name)) throw new Error(`Duplicate asset: ${name}`);
      assets.set(name, join(dir, name));
    }

    if (files.delete('latest-mac.yml')) {
      const arch = artifact.split('-').at(-1);
      if (arch !== 'x64' && arch !== 'arm64') throw new Error(`Unknown Mac architecture: ${artifact}`);
      const dmg = prefix + `mac-${arch}.dmg`;
      const zip = prefix + `mac-${arch}.zip`;
      add(dmg);
      add(zip);
      add(zip + '.blockmap');
      if (files.has(dmg + '.blockmap')) add(dmg + '.blockmap');
      mac.set(arch, await checkUpdate(dir, 'latest-mac.yml', version, zip, dmg));
    } else {
      const linux = files.has('latest-linux.yml');
      const name = linux ? 'latest-linux.yml' : 'latest.yml';
      const payload = prefix + (linux ? 'linux-x86_64.AppImage' : 'win-x64-setup.exe');
      add(name);
      add(payload);
      if (!linux || files.has(payload + '.blockmap')) add(payload + '.blockmap');
      await checkUpdate(dir, name, version, payload);
    }
    if (files.size) throw new Error(`Unexpected files in ${artifact}: ${[...files].join(', ')}`);
  }

  const x64 = mac.get('x64');
  const arm64 = mac.get('arm64');
  if (!x64 || !arm64 || !assets.has('latest.yml')) {
    throw new Error('Expected mac-x64, mac-arm64 and Windows candidates. Enable include_mac_x64.');
  }
  const merged = {
    version,
    // electron-updater compares os.release() (Darwin 22 on macOS 13) before downloading.
    minimumSystemVersion: '22.0.0',
    files: [x64.primary, arm64.primary],
    path: x64.primary.url,
    sha512: x64.primary.sha512,
    releaseDate: x64.releaseDate,
  };
  mkdirSync(output);
  for (const [name, path] of assets) copyFileSync(path, join(output, name));
  writeFileSync(join(output, 'latest-mac.yml'), stringify(merged, {
    indentSeq: false, lineWidth: 0, compat: 'yaml-1.1', singleQuote: true,
  }));

  const lines = [];
  for (const name of readdirSync(output).sort()) {
    lines.push(`${await sha256(join(output, name))}  ${name}\n`);
  }
  writeFileSync(join(output, sums), lines.join(''));
}
