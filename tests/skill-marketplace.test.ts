import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer as createHttpServer, type Server } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { publishSkillCatalogToR2 } from '../scripts/publish-skills-r2.ts';
import {
  DEFAULT_SKILLS_DIR,
  validateRepositorySkillCatalog,
} from '../scripts/skills-catalog.ts';
import { createServer } from '../server/index.ts';
import { SkillStore, SkillStoreError } from '../server/skills/store.ts';
import {
  isSafeSkillRelativePath,
  SKILL_CATEGORIES,
  validateSkillCatalogManifest,
  type SkillCatalogManifest,
} from '../shared/skill-catalog.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const WEB_DIST_DIR = path.join(REPO_ROOT, 'web', 'dist');
const CHROME_PATH =
  process.env.CHROME_PATH ||
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

describe('OpenTV Skill Marketplace MVP Tests', () => {
  const tempDirs: string[] = [];

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  after(async () => {
    for (const dir of tempDirs) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('validates repository skills/catalog.json schema, SHA-256 integrity, 7 tracks, MCP tools, and curated models', async () => {
    const result = await validateRepositorySkillCatalog(DEFAULT_SKILLS_DIR);
    assert.equal(result.ok, true, result.ok ? '' : result.errors.join('\n'));
    if (!result.ok) return;

    assert.ok(result.skillCount >= 12 && result.skillCount <= 20, `Expected 12-20 skills, got ${result.skillCount}`);
    assert.ok(result.fileCount > result.skillCount, 'Expected multi-file skill packages with references/');

    const presentCategories = new Set(result.manifest.skills.map((s) => s.category));
    for (const cat of SKILL_CATEGORIES) {
      assert.ok(presentCategories.has(cat), `Expected at least one skill in category "${cat}"`);
    }

    // Every official skill ships with a 16:9 WebP cover tracked in files[]
    for (const skill of result.manifest.skills) {
      assert.equal(skill.coverImage, 'assets/cover.webp', `Skill "${skill.id}" should declare assets/cover.webp`);
      const coverEntry = skill.files.find((f) => f.path === 'assets/cover.webp');
      assert.ok(coverEntry && coverEntry.mediaType === 'image/webp', `Skill "${skill.id}" missing image/webp cover entry`);
    }

    // Legacy slugs preserved for backward compatibility
    const slugs = new Set(result.manifest.skills.map((s) => s.resourceSlug));
    assert.ok(slugs.has('director'));
    assert.ok(slugs.has('short-drama'));
    assert.ok(slugs.has('comic-drama'));

    // Path safety checks
    assert.equal(isSafeSkillRelativePath('SKILL.md'), true);
    assert.equal(isSafeSkillRelativePath('references/camera-grammar.md'), true);
    assert.equal(isSafeSkillRelativePath('../package.json'), false);
    assert.equal(isSafeSkillRelativePath('.env'), false);
    assert.equal(isSafeSkillRelativePath('references/.secret.md'), false);
    assert.equal(isSafeSkillRelativePath('script.sh'), false);
    assert.equal(isSafeSkillRelativePath('/etc/passwd'), false);
    assert.equal(isSafeSkillRelativePath('a\\b.md'), false);

    // Schema rejects duplicate ids & malformed manifests
    const badCheck = validateSkillCatalogManifest({ schemaVersion: 2 });
    assert.equal(badCheck.ok, false);
  });

  it('supports hosted R2/CDN catalog fetch, SHA-256 tamper rejection, offline disk cache, and cold bundled fallback', async () => {
    const repoCheck = await validateRepositorySkillCatalog(DEFAULT_SKILLS_DIR);
    assert.equal(repoCheck.ok, true);
    if (!repoCheck.ok) return;

    const hostedObjects = new Map<string, Buffer>();
    for (const skill of repoCheck.manifest.skills) {
      for (const file of skill.files) {
        const bytes = await readFile(path.join(DEFAULT_SKILLS_DIR, skill.id, file.path));
        hostedObjects.set(file.sha256, bytes);
      }
    }

    let tamperNextBlob = false;
    let hostedManifest: SkillCatalogManifest;

    const server: Server = createHttpServer((req, res) => {
      const reqPath = new URL(req.url || '/', 'http://127.0.0.1').pathname;
      if (reqPath === '/open-tv/skills/main/catalog.json') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(hostedManifest));
        return;
      }
      if (reqPath.startsWith('/open-tv/skills/objects/')) {
        const hash = reqPath.slice('/open-tv/skills/objects/'.length);
        const bytes = hostedObjects.get(hash);
        if (!bytes) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' });
        res.end(tamperNextBlob ? Buffer.from('TAMPERED CONTENT') : bytes);
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as AddressInfo;
    const origin = `http://127.0.0.1:${addr.port}`;
    hostedManifest = {
      ...repoCheck.manifest,
      hostedBaseUrl: `${origin}/open-tv/skills`,
    };
    const catalogUrl = `${origin}/open-tv/skills/main/catalog.json`;
    const homeDir = await makeTempDir('opentv-hosted-home-');
    const emptyRepoDir = await makeTempDir('opentv-empty-repo-');

    try {
      const store = new SkillStore({
        repoSkillsDir: emptyRepoDir,
        homeDir,
        sourceMode: 'hosted',
        hostedCatalogUrl: catalogUrl,
      });

      const listed = await store.listCatalog();
      assert.equal(listed.source.mode, 'hosted');
      assert.equal(listed.source.stale, false);
      assert.equal(listed.skills.length, repoCheck.skillCount);

      // Tampered remote blob MUST fail SHA-256 integrity verification
      tamperNextBlob = true;
      await assert.rejects(
        () => store.readSkillFileBytes('cinematic-shot-designer', 'SKILL.md'),
        /SHA-256 verification failed/i,
      );
      tamperNextBlob = false;

      // Valid fetch caches blob to disk
      const detail = await store.getSkillDetail('cinematic-shot-designer', 'references/camera-grammar.md');
      assert.equal(detail.origin, 'hosted');
      assert.ok(detail.markdown.includes('Cinematic Shot Designer'));
      assert.ok(
        (detail.fileContents?.['references/camera-grammar.md'] ?? '').includes('Shot Scale & Lens Pairing'),
      );

      // Cross-origin hostedBaseUrl pivot MUST be rejected (prevents SSRF to loopback/foreign hosts)
      const ssrfHome = await makeTempDir('opentv-ssrf-home-');
      const ssrfStore = new SkillStore({
        repoSkillsDir: emptyRepoDir,
        homeDir: ssrfHome,
        sourceMode: 'hosted',
        hostedCatalogUrl: 'https://releases.open-design.ai/open-tv/skills/main/catalog.json',
        fetcher: (async (input: string | URL) => {
          const url = String(input);
          if (url.endsWith('/catalog.json')) {
            return new Response(
              JSON.stringify({
                ...repoCheck.manifest,
                hostedBaseUrl: 'http://127.0.0.1:41730/secret',
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          throw new Error(`Unexpected SSRF fetch to ${url}`);
        }) as typeof fetch,
      });
      await ssrfStore.listCatalog({ refresh: true });
      await assert.rejects(
        () => ssrfStore.readSkillFileBytes('cinematic-shot-designer', 'SKILL.md'),
        /does not match catalog origin/i,
      );
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }

    // Now server is offline: a fresh SkillStore with same homeDir serves offline disk cache
    const offlineStore = new SkillStore({
      repoSkillsDir: emptyRepoDir,
      homeDir,
      sourceMode: 'hosted',
      hostedCatalogUrl: catalogUrl,
    });
    const offlineList = await offlineStore.listCatalog({ refresh: true });
    assert.equal(offlineList.source.mode, 'cached');
    assert.equal(offlineList.source.stale, true);
    assert.ok(offlineList.source.warning?.includes('offline disk cache'));
    assert.equal(offlineList.skills.length, repoCheck.skillCount);

    const cachedFile = await offlineStore.readSkillFileBytes('cinematic-shot-designer', 'SKILL.md');
    assert.ok(cachedFile.bytes.toString('utf8').includes('Cinematic Shot Designer'));

    // Cold offline start with NO cache falls back gracefully to bundled repository skills
    const coldHome = await makeTempDir('opentv-cold-home-');
    const coldStore = new SkillStore({
      repoSkillsDir: DEFAULT_SKILLS_DIR,
      homeDir: coldHome,
      sourceMode: 'hosted',
      hostedCatalogUrl: catalogUrl,
    });
    const coldList = await coldStore.listCatalog({ refresh: true });
    assert.equal(coldList.source.mode, 'bundled-fallback');
    assert.equal(coldList.source.stale, true);
    assert.equal(coldList.skills.length, repoCheck.skillCount);
  });

  it('publishes immutable blobs, snapshot, and moving pointer in scripts/publish-skills-r2.ts with readback verification', async () => {
    const commit = 'abcdef1234567890abcdef1234567890abcdef12';

    // 1. Dry-run succeeds with no credentials or network
    const dryRes = await publishSkillCatalogToR2({
      skillsDir: DEFAULT_SKILLS_DIR,
      commit,
      endpoint: '',
      bucket: '',
      dryRun: true,
    });
    assert.equal(dryRes.ok, true);
    assert.equal(dryRes.dryRun, true);
    assert.ok(dryRes.uploadedObjects.length >= 18);
    assert.ok(dryRes.snapshotUrl.includes(`/snapshots/${commit}/catalog.json`));
    assert.ok(dryRes.pointerUrl?.endsWith('/main/catalog.json'));

    // 2. Full mocked R2 publish + public HTTP readback check + HTTP 412 idempotency
    const bucketStore = new Map<string, { body: Buffer; cacheControl: string; ifNoneMatch: boolean }>();
    const awsCalls: string[][] = [];

    const mockOrigin = 'https://releases.open-design.ai';
    const fakeExecute = async (cmd: string, args: string[]) => {
      assert.equal(cmd, 'aws');
      awsCalls.push(args);
      const key = args[args.indexOf('--key') + 1]!;
      const bodyPath = args[args.indexOf('--body') + 1]!;
      const cacheControl = args[args.indexOf('--cache-control') + 1]!;
      const ifNoneMatch = args.includes('--if-none-match');
      if (ifNoneMatch && bucketStore.has(key)) {
        throw new Error('An error occurred (PreconditionFailed) when calling PutObject (412)');
      }
      bucketStore.set(key, {
        body: await readFile(bodyPath),
        cacheControl,
        ifNoneMatch,
      });
      return '{"ETag":"mock"}';
    };

    const fakeFetcher = (async (input: string | URL) => {
      const url = new URL(String(input));
      const key = url.pathname.replace(/^\/+/, '');
      const stored = bucketStore.get(key);
      if (!stored) return new Response('Not Found', { status: 404 });
      return new Response(new Uint8Array(stored.body), { status: 200 });
    }) as typeof fetch;

    const liveRes = await publishSkillCatalogToR2(
      {
        skillsDir: DEFAULT_SKILLS_DIR,
        commit,
        endpoint: 'https://demoaccount.r2.cloudflarestorage.com/',
        bucket: 'opentv-public-releases',
        publicOrigin: mockOrigin,
        prefix: 'open-tv/skills',
        channel: 'main',
        promote: true,
        dryRun: false,
      },
      {
        execute: fakeExecute,
        fetcher: fakeFetcher,
        currentMainCommit: async () => commit,
      },
    );
    assert.equal(liveRes.ok, true);
    assert.equal(liveRes.dryRun, false);
    assert.ok(bucketStore.has('open-tv/skills/main/catalog.json'));
    assert.equal(
      bucketStore.get('open-tv/skills/main/catalog.json')?.cacheControl,
      'no-cache, max-age=0, must-revalidate',
    );
    assert.equal(
      bucketStore.get(`open-tv/skills/snapshots/${commit}/catalog.json`)?.cacheControl,
      'public, max-age=31536000, immutable',
    );

    // Re-running same commit reuses immutable objects via HTTP 412 without throwing
    const replayRes = await publishSkillCatalogToR2(
      {
        skillsDir: DEFAULT_SKILLS_DIR,
        commit,
        endpoint: 'https://demoaccount.r2.cloudflarestorage.com/',
        bucket: 'opentv-public-releases',
        publicOrigin: mockOrigin,
        prefix: 'open-tv/skills',
        channel: 'main',
        promote: true,
        dryRun: false,
      },
      {
        execute: fakeExecute,
        fetcher: fakeFetcher,
        currentMainCommit: async () => commit,
      },
    );
    assert.equal(replayRes.ok, true);

    // Promoting a stale commit to main must be rejected
    await assert.rejects(
      () =>
        publishSkillCatalogToR2(
          {
            skillsDir: DEFAULT_SKILLS_DIR,
            commit,
            endpoint: 'https://demoaccount.r2.cloudflarestorage.com/',
            bucket: 'opentv-public-releases',
            publicOrigin: mockOrigin,
            prefix: 'open-tv/skills',
            channel: 'main',
            promote: true,
            dryRun: false,
          },
          {
            execute: fakeExecute,
            fetcher: fakeFetcher,
            currentMainCommit: async () => '9999999999999999999999999999999999999999',
          },
        ),
      /stale commit/i,
    );
  });

  it('enforces path security on custom import, ownership protection on host install, dynamic MCP resources, and Agent mounting', async () => {
    const tmpRoot = await makeTempDir('opentv-skill-api-');
    const projectsDir = path.join(tmpRoot, 'projects');
    const cfgDir = path.join(tmpRoot, 'cfg');
    const skillHome = path.join(tmpRoot, 'opentv-home');
    const fakeUserHome = path.join(tmpRoot, 'user-home');
    await mkdir(fakeUserHome, { recursive: true });

    const isolatedEnv: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: fakeUserHome,
      USERPROFILE: fakeUserHome,
      CLAUDE_CONFIG_DIR: path.join(fakeUserHome, '.claude'),
    };

    const skillStore = new SkillStore({
      repoSkillsDir: DEFAULT_SKILLS_DIR,
      homeDir: skillHome,
      sourceMode: 'repository',
      env: isolatedEnv,
    });

    const handle = await createServer({
      port: 0,
      host: '127.0.0.1',
      projectsDir,
      configPath: path.join(cfgDir, 'config.json'),
      templatesPath: path.join(cfgDir, 'templates.json'),
      skillStore,
      enableWatcher: false,
    });

    try {
      const { url } = await handle.listen(0, '127.0.0.1');

      // 1. GET /api/skills with search & category filtering
      const listRes = await fetch(`${url}/api/skills`);
      assert.equal(listRes.status, 200);
      const listData = (await listRes.json()) as {
        skills: Array<{ id: string; category: string; slashCommand: string; files: Array<{ path: string; sha256: string }> }>;
        source: { mode: string };
      };
      assert.equal(listData.source.mode, 'repository');
      assert.ok(listData.skills.length >= 15);

      const filmRes = await fetch(`${url}/api/skills?category=film-directing&q=camera`);
      assert.equal(filmRes.status, 200);
      const filmData = (await filmRes.json()) as { skills: Array<{ id: string }> };
      assert.ok(filmData.skills.some((s) => s.id === 'cinematic-shot-designer'));

      // 2. Detail + multi-file read + path traversal rejection
      const detailRes = await fetch(`${url}/api/skills/cinematic-shot-designer`);
      assert.equal(detailRes.status, 200);
      const detailJson = (await detailRes.json()) as { skill: { markdown: string; files: Array<{ path: string }> } };
      assert.ok(detailJson.skill.markdown.includes('Cinematic Shot Designer'));
      assert.ok(detailJson.skill.files.some((f) => f.path === 'references/camera-grammar.md'));

      const refFileRes = await fetch(
        `${url}/api/skills/cinematic-shot-designer/files?path=${encodeURIComponent('references/camera-grammar.md')}`,
      );
      assert.equal(refFileRes.status, 200);
      const refFileJson = (await refFileRes.json()) as { content: string };
      assert.ok(refFileJson.content.includes('Shot Scale & Lens Pairing'));

      const traversalRes = await fetch(
        `${url}/api/skills/cinematic-shot-designer/files?path=${encodeURIComponent('../package.json')}`,
      );
      assert.equal(traversalRes.status, 400);

      // 2a. Skill 16:9 cover image asset endpoint (ETag/304 + strict raster-only guard)
      const firstWithCover = listData.skills.find((s) => s.id === 'cinematic-shot-designer') as
        | { coverImage?: string; coverUrl?: string }
        | undefined;
      assert.equal(firstWithCover?.coverImage, 'assets/cover.webp');
      assert.ok(firstWithCover?.coverUrl?.startsWith('/api/skills/cinematic-shot-designer/asset?'));
      const coverRes = await fetch(`${url}${firstWithCover!.coverUrl}`);
      assert.equal(coverRes.status, 200);
      assert.equal(coverRes.headers.get('content-type'), 'image/webp');
      assert.equal(coverRes.headers.get('x-content-type-options'), 'nosniff');
      const etag = coverRes.headers.get('etag');
      assert.ok(etag && etag.startsWith('"'));
      const coverBytes = Buffer.from(await coverRes.arrayBuffer());
      assert.equal(coverBytes.subarray(0, 4).toString('ascii'), 'RIFF');
      assert.equal(coverBytes.subarray(8, 12).toString('ascii'), 'WEBP');

      const notModifiedRes = await fetch(`${url}${firstWithCover!.coverUrl}`, {
        headers: { 'If-None-Match': etag! },
      });
      assert.equal(notModifiedRes.status, 304);

      const nonImageAssetRes = await fetch(
        `${url}/api/skills/cinematic-shot-designer/asset?path=${encodeURIComponent('SKILL.md')}`,
      );
      assert.equal(nonImageAssetRes.status, 400);

      const svgAssetRes = await fetch(
        `${url}/api/skills/cinematic-shot-designer/asset?path=${encodeURIComponent('assets/xss.svg')}`,
      );
      assert.equal(svgAssetRes.status, 400);

      // 2b. CSRF / Content-Type & cross-origin Origin rejection on mutating endpoints
      const textPlainCsrf = await fetch(`${url}/api/skills/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: '{}',
      });
      assert.equal(textPlainCsrf.status, 415);

      const crossOriginCsrf = await fetch(`${url}/api/skills/install`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example.com',
        },
        body: JSON.stringify({ host: 'agents' }),
      });
      assert.equal(crossOriginCsrf.status, 403);

      // 2c. HTTP MCP resources/templates/list parity with Stdio MCP
      const mcpTplRes = await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'resources/templates/list', params: {} }),
      });
      const mcpTplJson = (await mcpTplRes.json()) as { result?: { resourceTemplates?: Array<{ uriTemplate: string }> } };
      assert.ok(
        mcpTplJson.result?.resourceTemplates?.some((t) => t.uriTemplate === 'opentv://skills/{slug}'),
        'Expected HTTP MCP to expose opentv://skills/{slug} resource template',
      );

      // 3. Custom skill import security guards
      const badHiddenDir = path.join(tmpRoot, 'bad-hidden');
      await mkdir(badHiddenDir, { recursive: true });
      await writeFile(path.join(badHiddenDir, 'SKILL.md'), '---\nname: bad-hidden\ndescription: test\n---\n# Bad', 'utf8');
      await writeFile(path.join(badHiddenDir, '.env'), 'SECRET=1', 'utf8');
      const hiddenRes = await fetch(`${url}/api/skills/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceDir: badHiddenDir }),
      });
      assert.equal(hiddenRes.status, 400);

      const badSymlinkDir = path.join(tmpRoot, 'bad-symlink');
      await mkdir(badSymlinkDir, { recursive: true });
      await writeFile(path.join(badSymlinkDir, 'SKILL.md'), '---\nname: bad-symlink\ndescription: test\n---\n# Bad', 'utf8');
      await symlink(path.join(REPO_ROOT, 'package.json'), path.join(badSymlinkDir, 'leak.json'));
      const symRes = await fetch(`${url}/api/skills/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceDir: badSymlinkDir }),
      });
      assert.equal(symRes.status, 400);

      // 4. Valid custom multi-file skill import -> dynamically exposed in MCP resources & Agent runtime
      const customSrc = path.join(tmpRoot, 'my-custom-noir');
      await mkdir(path.join(customSrc, 'references'), { recursive: true });
      await writeFile(
        path.join(customSrc, 'SKILL.md'),
        [
          '---',
          'name: custom-noir-lighting',
          'description: Original custom film-noir chiaroscuro lighting playbook for OpenTV.',
          '---',
          '',
          '# Custom Noir Lighting',
          'Use opentv_get_canvas and opentv_update_node. Never spend credits before user approval.',
        ].join('\n'),
        'utf8',
      );
      await writeFile(
        path.join(customSrc, 'references', 'shadows.md'),
        '# Shadow Ratios\nUse 8:1 key-to-fill Venetian blind patterns.\n',
        'utf8',
      );
      await writeFile(
        path.join(customSrc, 'cover.webp'),
        await readFile(path.join(DEFAULT_SKILLS_DIR, 'cinematic-shot-designer', 'assets', 'cover.webp')),
      );

      const importRes = await fetch(`${url}/api/skills/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceDir: customSrc, category: 'film-directing' }),
      });
      assert.equal(importRes.status, 201);
      const imported = (await importRes.json()) as {
        skill: { id: string; resourceUri: string; coverImage?: string; coverUrl?: string; files: unknown[] };
      };
      assert.equal(imported.skill.id, 'custom-noir-lighting');
      assert.equal(imported.skill.resourceUri, 'opentv://skills/custom-noir-lighting');
      assert.equal(imported.skill.coverImage, 'cover.webp');
      assert.ok(imported.skill.coverUrl?.startsWith('/api/skills/custom-noir-lighting/asset?'));
      assert.equal(imported.skill.files.length, 3);
      const customCoverRes = await fetch(`${url}${imported.skill.coverUrl}`);
      assert.equal(customCoverRes.status, 200);
      assert.equal(customCoverRes.headers.get('content-type'), 'image/webp');

      // Custom skill import rejects invalid executionBoundary and official slashCommand collisions
      const badBoundaryRes = await fetch(`${url}/api/skills/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceDir: customSrc, id: 'valid-custom-two', executionBoundary: 'invalid-mode' }),
      });
      assert.equal(badBoundaryRes.status, 400);

      const slashCollideRes = await fetch(`${url}/api/skills/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceDir: customSrc, id: 'shot-designer' }),
      });
      assert.equal(slashCollideRes.status, 409);

      // Dynamic MCP resources/list & resources/read include the imported custom skill
      const mcpListRes = await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'resources/list', params: {} }),
      });
      const mcpListJson = (await mcpListRes.json()) as { result: { resources: Array<{ uri: string }> } };
      assert.ok(
        mcpListJson.result.resources.some((r) => r.uri === 'opentv://skills/custom-noir-lighting'),
        'Expected custom imported skill to appear dynamically in MCP resources/list',
      );

      const mcpReadRes = await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'resources/read',
          params: { uri: 'opentv://skills/custom-noir-lighting' },
        }),
      });
      const mcpReadJson = (await mcpReadRes.json()) as { result?: { contents: Array<{ text: string }> } };
      assert.ok(mcpReadJson.result?.contents[0]?.text.includes('Custom Noir Lighting'));

      // 5. Disable skill via PATCH -> removed from MCP resources/list and rejected on resources/read
      const disableRes = await fetch(`${url}/api/skills/custom-noir-lighting`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: false }),
      });
      assert.equal(disableRes.status, 200);

      const mcpAfterDisable = await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'resources/list', params: {} }),
      });
      const mcpAfterDisableJson = (await mcpAfterDisable.json()) as { result: { resources: Array<{ uri: string }> } };
      assert.equal(
        mcpAfterDisableJson.result.resources.some((r) => r.uri === 'opentv://skills/custom-noir-lighting'),
        false,
      );

      // Re-enable before install & Agent mounting check
      await fetch(`${url}/api/skills/custom-noir-lighting`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      });

      // 6. Install to local Agent dir + ownership conflict protection
      const installRes = await fetch(`${url}/api/skills/cinematic-shot-designer/install`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ host: 'agents' }),
      });
      assert.equal(installRes.status, 200);
      const installJson = (await installRes.json()) as { ok: boolean; skillsDirectory: string; installedSkills: string[] };
      assert.equal(installJson.ok, true);
      assert.deepEqual(installJson.installedSkills, ['cinematic-shot-designer']);
      const installedRefPath = path.join(
        installJson.skillsDirectory,
        'cinematic-shot-designer',
        'references',
        'camera-grammar.md',
      );
      assert.equal(existsSync(installedRefPath), true);
      assert.equal(
        existsSync(path.join(installJson.skillsDirectory, 'cinematic-shot-designer', 'opentv-install.json')),
        true,
      );

      // Foreign non-OpenTV skill folder must reject with 409 unless force=true
      const foreignDir = path.join(fakeUserHome, '.claude', 'skills', 'opentv-director');
      await mkdir(foreignDir, { recursive: true });
      await writeFile(path.join(foreignDir, 'SKILL.md'), '# Foreign user skill', 'utf8');
      const conflictRes = await fetch(`${url}/api/skills/opentv-director/install`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ host: 'claude' }),
      });
      assert.equal(conflictRes.status, 409);

      // 7. AgentRuntime mounts explicit skillIds & inline /slash commands, ignores Unix paths, and enforces plan-only
      const { project, canvas } = await handle.store.createProject({ name: 'Skill Mount Test' });
      const resolved = await handle.agentRuntime.resolveMentions(
        project.id,
        canvas.id,
        '/shot-designer 雨夜地铁站台分别戏',
        [],
        [],
        ['custom-noir-lighting'],
      );
      assert.ok(resolved.skillsPromptBlock?.includes('cinematic-shot-designer'));
      assert.ok(resolved.skillsPromptBlock?.includes('custom-noir-lighting'));
      assert.ok(resolved.skillsPromptBlock?.includes('boundary="plan-only"'));
      assert.equal(resolved.enforcePlanOnly, undefined);

      // Pure plan-only mounted skill enforces read-only plan mode; Unix path /director/notes.md does NOT falsely mount /director
      const planOnlyResolved = await handle.agentRuntime.resolveMentions(
        project.id,
        canvas.id,
        '请参考 /director/notes.md 里的草稿',
        [],
        [],
        ['cinematic-shot-designer'],
      );
      assert.equal(planOnlyResolved.enforcePlanOnly, true);
      assert.equal(planOnlyResolved.skillsPromptBlock?.includes('id="opentv-director"'), false);

      // Arbitrary skillsDirectory passed via HTTP is ignored (never writes outside host dir)
      const victimDir = path.join(tmpRoot, 'victim-dir');
      await mkdir(path.join(victimDir, 'cinematic-shot-designer'), { recursive: true });
      await writeFile(path.join(victimDir, 'cinematic-shot-designer', 'keep.txt'), 'safe', 'utf8');
      await fetch(`${url}/api/skills/cinematic-shot-designer/install`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ host: 'agents', skillsDirectory: victimDir, force: true }),
      });
      assert.equal(await readFile(path.join(victimDir, 'cinematic-shot-designer', 'keep.txt'), 'utf8'), 'safe');

      // 8. Delete custom skill works; deleting official skill is rejected
      const delCustom = await fetch(`${url}/api/skills/custom-noir-lighting`, { method: 'DELETE' });
      assert.equal(delCustom.status, 200);
      const delOfficial = await fetch(`${url}/api/skills/opentv-director`, { method: 'DELETE' });
      assert.equal(delOfficial.status, 404);
    } finally {
      await handle.close();
    }
  });

  it('renders /skills Marketplace UI, filters, previews multi-file source, and mounts / skills in Home Composer in headless Chrome', async (t) => {
    const indexPath = path.join(WEB_DIST_DIR, 'index.html');
    if (!existsSync(indexPath) || !existsSync(CHROME_PATH)) {
      t.skip('Requires built web/dist and local Chrome binary');
      return;
    }

    const tmpRoot = await makeTempDir('opentv-skills-ui-');
    const skillStore = new SkillStore({
      repoSkillsDir: DEFAULT_SKILLS_DIR,
      homeDir: path.join(tmpRoot, 'opentv-home'),
      sourceMode: 'repository',
      env: {
        ...process.env,
        HOME: path.join(tmpRoot, 'user-home'),
        USERPROFILE: path.join(tmpRoot, 'user-home'),
      },
    });

    const handle = await createServer({
      port: 0,
      host: '127.0.0.1',
      projectsDir: path.join(tmpRoot, 'projects'),
      configPath: path.join(tmpRoot, 'config.json'),
      templatesPath: path.join(tmpRoot, 'templates.json'),
      webDistDir: WEB_DIST_DIR,
      skillStore,
      enableWatcher: false,
    });

    const { url } = await handle.listen(0, '127.0.0.1');
    const browser = await puppeteer.launch({
      executablePath: CHROME_PATH,
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu'],
    });

    const pageErrors: string[] = [];
    const http500s: string[] = [];

    try {
      const page = await browser.newPage();
      await page.setViewport({ width: 1366, height: 860 });
      page.on('pageerror', (err) => pageErrors.push(err instanceof Error ? err.message : String(err)));
      page.on('response', (res) => {
        if (res.status() >= 500) http500s.push(`${res.status()} ${res.url()}`);
      });

      // 1. Open /skills directly and verify cards & 16:9 covers render cleanly
      await page.goto(`${url}/skills`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForSelector('[data-testid="skills-grid"]', { timeout: 10_000 });
      const cardCount = await page.$$eval('[data-testid^="skill-card-"]', (els) => els.length);
      assert.ok(cardCount >= 15, `Expected >= 15 skill cards, rendered ${cardCount}`);
      await page.waitForFunction(
        () => {
          const imgs = Array.from(document.querySelectorAll('[data-testid^="skill-cover-"] img'));
          return imgs.length >= 15 && imgs.every((img) => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth > 0);
        },
        { timeout: 10_000 },
      );

      // 2. Filter by category & search
      await page.click('[data-testid="skills-cat-film-directing"]');
      const filmCount = await page.$$eval('[data-testid^="skill-card-"]', (els) => els.length);
      assert.ok(filmCount >= 3 && filmCount < cardCount);

      await page.type('[data-testid="skills-search-input"]', 'shot-designer');
      await page.waitForSelector('[data-testid="skill-card-cinematic-shot-designer"]', { timeout: 5_000 });

      // 3. Open Detail Modal, verify hero cover & rendered Markdown (frontmatter + headings + lists + table), and switch to references/camera-grammar.md
      await page.click('[data-testid="skill-detail-btn-cinematic-shot-designer"]');
      await page.waitForSelector('[data-testid="skill-detail-modal"]', { timeout: 10_000 });
      await page.waitForSelector('[data-testid="skill-detail-cover"] img', { timeout: 5_000 });
      const coverTabCount = await page.$$eval('[data-testid="skill-file-tab-assets/cover.webp"]', (els) => els.length);
      assert.equal(coverTabCount, 0, 'Binary cover image should not appear in text source file tabs');
      const mdCheck = await page.evaluate(() => {
        const preview = document.querySelector('[data-testid="skill-source-preview"]');
        return {
          hasFrontmatter: Boolean(preview?.querySelector('[data-testid="skill-md-frontmatter"]')),
          h1Count: preview?.querySelectorAll('h1').length ?? 0,
          h2Count: preview?.querySelectorAll('h2').length ?? 0,
          listCount: preview?.querySelectorAll('ul, ol').length ?? 0,
          hasRawHashPrefix: (preview?.textContent || '').includes('## 1.'),
        };
      });
      assert.equal(mdCheck.hasFrontmatter, true, 'Expected structured YAML frontmatter card in preview mode');
      assert.ok(mdCheck.h1Count >= 1 && mdCheck.h2Count >= 2, `Expected rendered headings, got ${JSON.stringify(mdCheck)}`);
      assert.ok(mdCheck.listCount >= 1, 'Expected rendered Markdown lists');
      assert.equal(mdCheck.hasRawHashPrefix, false, 'Rendered Markdown should not show raw ## heading tokens');

      await page.waitForSelector('[data-testid="skill-file-tab-references/camera-grammar.md"]', { timeout: 5_000 });
      await page.click('[data-testid="skill-file-tab-references/camera-grammar.md"]');
      await page.waitForFunction(
        () =>
          (document.querySelector('[data-testid="skill-source-preview"]')?.textContent || '').includes('Shot Scale') &&
          (document.querySelectorAll('[data-testid="skill-source-preview"] table').length ?? 0) >= 1,
        { timeout: 5_000 },
      );

      // Verify toggling to Raw mode displays verbatim Markdown source
      await page.click('[data-testid="skill-view-mode-raw"]');
      await page.waitForSelector('[data-testid="skill-source-code"]', { timeout: 5_000 });
      const rawText = await page.$eval('[data-testid="skill-source-code"]', (el) => el.textContent || '');
      assert.ok(rawText.includes('# '), 'Raw view should preserve literal Markdown source');

      // 4. Click "Mount in Studio Chat" -> navigates to Home with mounted skill chip!
      await page.click('[data-testid="skill-detail-use-btn"]');
      await page.waitForSelector('[data-testid="home-view"]', { timeout: 10_000 });
      await page.waitForSelector('[data-testid="home-mounted-skill-cinematic-shot-designer"]', { timeout: 5_000 });

      // 5. Open / slash picker in Home Composer and mount a second skill
      await page.click('[data-testid="home-composer-slash-btn"]');
      await page.waitForSelector('[data-testid="home-slash-popover"]', { timeout: 5_000 });
      await page.click('[data-testid="home-slash-skill-canvas-asset-wiring-auditor"]');
      await page.waitForSelector('[data-testid="home-mounted-skill-canvas-asset-wiring-auditor"]', { timeout: 5_000 });

      assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
      assert.deepEqual(http500s, [], `Unexpected HTTP 500s: ${http500s.join('; ')}`);
    } finally {
      await browser.close();
      await handle.close();
    }
  });
});
