import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer as createHttpServer, type Server } from 'node:http';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { NATIVE_AGENT_TOOLS } from '../server/agents/runtime.ts';
import { createServer } from '../server/index.ts';
import { PluginError } from '../server/plugins/errors.ts';
import {
  checkLarkCliStatus,
  collectLarkCliCandidates,
  parseFeishuDocInput,
  renderFeishuTableToMarkdown,
  validateFeishuMediaToken,
  type ExecFileLike,
  type FeishuPluginDeps,
} from '../server/plugins/feishu-doc.ts';
import {
  extractTitleFromMarkdown,
  MAX_MARKDOWN_CHARS,
  parseStructuredShotsFromMarkdown,
  prepareMarkdownScript,
} from '../server/plugins/markdown-import.ts';
import { PluginRegistry } from '../server/plugins/registry.ts';
import { ProjectStore } from '../server/projects/store.ts';
import { ProviderService } from '../server/providers/store.ts';
import type { ProviderGatewayLike } from '../server/workflows/executor.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const WEB_DIST_DIR = path.join(REPO_ROOT, 'web', 'dist');
const CHROME_PATH =
  process.env.CHROME_PATH ||
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

// Minimal valid 1x1 PNG buffer for Feishu media download tests
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64',
);

const MOCK_WORKFLOW_PROVIDERS: ProviderGatewayLike = {
  async generateText() {
    throw new Error('Offline test provider: use deterministic fallback');
  },
  async generateImage() {
    throw new Error('Not used in plugin tests');
  },
  async generateVideo() {
    throw new Error('Not used in plugin tests');
  },
  async generateAudio() {
    throw new Error('Not used in plugin tests');
  },
};

interface MockFeishuOpenApiHandle {
  origin: string;
  requests: Array<{ method: string; path: string; auth?: string }>;
  setBlocksFail: (fail: boolean) => void;
  close: () => Promise<void>;
}

async function startMockFeishuOpenApi(opts: {
  expectedAppId: string;
  expectedAppSecret: string;
}): Promise<MockFeishuOpenApiHandle> {
  const requests: Array<{ method: string; path: string; auth?: string }> = [];
  let blocksFail = false;
  const issuedToken = 't-mock-tenant-access-token-secret-xyz';

  const server: Server = createHttpServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const auth = req.headers.authorization;
    requests.push({
      method: req.method || 'GET',
      path: `${reqUrl.pathname}${reqUrl.search}`,
      ...(auth ? { auth } : {}),
    });

    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const sendJson = (status: number, body: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(body));
      };

      if (req.method === 'POST' && reqUrl.pathname === '/open-apis/auth/v3/tenant_access_token/internal') {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as {
          app_id?: string;
          app_secret?: string;
        };
        if (body.app_id !== opts.expectedAppId || body.app_secret !== opts.expectedAppSecret) {
          sendJson(401, {
            code: 10003,
            msg: `Invalid app credentials for app_secret=${body.app_secret}`,
          });
          return;
        }
        sendJson(200, { code: 0, msg: 'ok', tenant_access_token: issuedToken, expire: 7200 });
        return;
      }

      if (auth !== `Bearer ${issuedToken}`) {
        sendJson(401, { code: 99991663, msg: 'Invalid tenant access token' });
        return;
      }

      if (reqUrl.pathname === '/open-apis/wiki/v2/spaces/get_node') {
        const token = reqUrl.searchParams.get('token');
        if (token === 'WikNodeToken1234567890') {
          sendJson(200, {
            code: 0,
            data: {
              node: {
                node_token: token,
                obj_type: 'docx',
                obj_token: 'DoxResolvedFromWiki1234',
                title: 'Wiki 剧本：长安霓虹夜',
              },
            },
          });
          return;
        }
        if (token === 'WikSlideToken123456789') {
          sendJson(200, {
            code: 0,
            data: {
              node: {
                node_token: token,
                obj_type: 'slides',
                obj_token: 'Sld123456789012345',
                title: '宣发PPT',
              },
            },
          });
          return;
        }
        sendJson(404, { code: 131005, msg: 'Wiki node not found' });
        return;
      }

      if (reqUrl.pathname === '/open-apis/docx/v1/documents/DoxResolvedFromWiki1234') {
        sendJson(200, {
          code: 0,
          data: {
            document: {
              document_id: 'DoxResolvedFromWiki1234',
              revision_id: 9,
              title: '长安霓虹夜 · 第一集',
            },
          },
        });
        return;
      }

      if (reqUrl.pathname === '/open-apis/docx/v1/documents/DoxResolvedFromWiki1234/blocks') {
        if (blocksFail) {
          sendJson(500, { code: 500, msg: 'blocks endpoint unavailable' });
          return;
        }
        sendJson(200, {
          code: 0,
          data: {
            has_more: false,
            items: [
              {
                block_type: 1,
                page: { elements: [{ text_run: { content: '长安霓虹夜 · 第一集' } }] },
              },
              {
                block_type: 4,
                heading2: { elements: [{ text_run: { content: '镜头 1 朱雀街雨夜' } }] },
              },
              {
                block_type: 12,
                bullet: { elements: [{ text_run: { content: '场景：赛博长安朱雀大街，全息灯笼倒映雨面。' } }] },
              },
              {
                block_type: 12,
                bullet: { elements: [{ text_run: { content: '台词：沈清轻声说，今晚的夜市藏着秘密。' } }] },
              },
              {
                block_type: 4,
                heading2: { elements: [{ text_run: { content: '镜头 2 玉佩异动' } }] },
              },
              {
                block_type: 2,
                text: { elements: [{ text_run: { content: '沈清取出半块荧光玉佩，镜头推进特写。' } }] },
              },
              {
                block_type: 27,
                image: { token: 'imgTokenFeishu001' },
              },
            ],
          },
        });
        return;
      }

      if (reqUrl.pathname === '/open-apis/docx/v1/documents/DoxResolvedFromWiki1234/raw_content') {
        sendJson(200, {
          code: 0,
          data: {
            content: '# 长安霓虹夜（Raw Fallback）\n\n沈清走在朱雀大街的细雨中。',
          },
        });
        return;
      }

      if (reqUrl.pathname === '/open-apis/drive/v1/medias/imgTokenFeishu001/download') {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(TINY_PNG);
        return;
      }

      sendJson(404, { code: 404, msg: `Unknown mock path: ${reqUrl.pathname}` });
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as AddressInfo;

  return {
    origin: `http://127.0.0.1:${addr.port}`,
    requests,
    setBlocksFail: (fail: boolean) => {
      blocksFail = fail;
    },
    close: () =>
      new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

describe('OpenTV Document Plugins (Feishu Dual-Mode & Markdown Importer)', () => {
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

  it('strictly validates Feishu URLs and tokens while rejecting SSRF, injection, and traversal payloads', () => {
    // Valid Feishu / Lark URLs and raw tokens
    const docx = parseFeishuDocInput('https://powerformer.feishu.cn/docx/Abcdef12345678901234?from=share#anchor');
    assert.equal(docx.docType, 'docx');
    assert.equal(docx.token, 'Abcdef12345678901234');
    assert.equal(docx.brand, 'feishu');
    assert.equal(docx.canonicalUrl, 'https://powerformer.feishu.cn/docx/Abcdef12345678901234');
    assert.equal(docx.cliTarget, 'https://powerformer.feishu.cn/docx/Abcdef12345678901234');

    const wiki = parseFeishuDocInput('https://team.larksuite.com/wiki/WikNodeToken1234567890/');
    assert.equal(wiki.docType, 'wiki');
    assert.equal(wiki.brand, 'lark');
    assert.equal(wiki.canonicalUrl, 'https://team.larksuite.com/wiki/WikNodeToken1234567890');

    const larkOffice = parseFeishuDocInput('https://corp.larkoffice.com/docx/LarkOfficeDoc98765432');
    assert.equal(larkOffice.docType, 'docx');
    assert.equal(larkOffice.brand, 'lark');

    const baseDoc = parseFeishuDocInput(
      'https://powerformer.feishu.cn/base/Bas12345678901234?table=tblShotList01&view=vewDefault01&ignored=--evil',
    );
    assert.equal(baseDoc.docType, 'base');
    assert.equal(baseDoc.token, 'Bas12345678901234');
    assert.equal(baseDoc.tableId, 'tblShotList01');
    assert.equal(baseDoc.viewId, 'vewDefault01');
    assert.equal(baseDoc.cliTarget, 'https://powerformer.feishu.cn/base/Bas12345678901234');
    assert.equal(
      baseDoc.canonicalUrl,
      'https://powerformer.feishu.cn/base/Bas12345678901234?table=tblShotList01&view=vewDefault01',
    );

    const sheetDoc = parseFeishuDocInput(
      'https://team.larksuite.com/spreadsheets/Sht12345678901234?sheet=0b1c2d',
    );
    assert.equal(sheetDoc.docType, 'sheets');
    assert.equal(sheetDoc.brand, 'lark');
    assert.equal(sheetDoc.token, 'Sht12345678901234');
    assert.equal(sheetDoc.sheetId, '0b1c2d');
    assert.equal(sheetDoc.cliTarget, 'https://team.larksuite.com/sheets/Sht12345678901234');

    // Invalid table/sheet query params (including flag-like leading hyphens) are ignored instead of passed through
    const badQueryBase = parseFeishuDocInput(
      'https://powerformer.feishu.cn/base/Bas12345678901234?table=--bad-flag&view=../../etc',
    );
    assert.equal(badQueryBase.tableId, undefined);
    assert.equal(badQueryBase.viewId, undefined);

    const badQuerySheet = parseFeishuDocInput(
      'https://powerformer.feishu.cn/sheets/Sht12345678901234?sheet=--dry-run',
    );
    assert.equal(badQuerySheet.sheetId, undefined);

    // Wiki URLs preserve validated table/view/sheet query params while keeping cliTarget clean
    const wikiWithParams = parseFeishuDocInput(
      'https://powerformer.feishu.cn/wiki/WikNodeToken1234567890?table=tblShot01&view=vewMain01&sheet=sh01',
    );
    assert.equal(wikiWithParams.docType, 'wiki');
    assert.equal(wikiWithParams.tableId, 'tblShot01');
    assert.equal(wikiWithParams.viewId, 'vewMain01');
    assert.equal(wikiWithParams.sheetId, 'sh01');
    assert.equal(wikiWithParams.cliTarget, 'https://powerformer.feishu.cn/wiki/WikNodeToken1234567890');

    const rawToken = parseFeishuDocInput('Z1FjAbCdEfGhIjKlMnOpQr');
    assert.equal(rawToken.docType, 'unknown');
    assert.equal(rawToken.token, 'Z1FjAbCdEfGhIjKlMnOpQr');
    assert.equal(rawToken.cliTarget, 'Z1FjAbCdEfGhIjKlMnOpQr');

    // Invalid / malicious inputs must be rejected
    const badInputs = [
      '',
      '   ',
      'http://powerformer.feishu.cn/docx/Abcdef12345678901234', // non-HTTPS
      'https://evil-feishu.cn/docx/Abcdef12345678901234', // suffix spoofing
      'https://feishu.cn.evil.com/docx/Abcdef12345678901234', // subdomain spoofing
      'https://127.0.0.1/docx/Abcdef12345678901234', // loopback SSRF
      'https://169.254.169.254/latest/meta-data', // metadata SSRF
      'https://user:pass@powerformer.feishu.cn/docx/Abcdef12345678901234', // credentials in URL
      'https://powerformer.feishu.cn:8443/docx/Abcdef12345678901234', // custom port
      'https://powerformer.feishu.cn/slides/Sld12345678901234', // unsupported slides
      'https://powerformer.feishu.cn/mindnotes/Mnd12345678901234', // unsupported mindnotes
      'https://powerformer.feishu.cn/drive/folder/Fld12345678901234', // unsupported drive
      'https://powerformer.feishu.cn/docx/../../etc/passwd', // path traversal
      '--doc=Abcdef12345678901234', // CLI flag injection
      'Abcdef12345678; rm -rf /', // command injection
      'file:///etc/passwd',
      'short', // too short token
    ];
    for (const input of badInputs) {
      assert.throws(
        () => parseFeishuDocInput(input),
        (err: unknown) => err instanceof PluginError && err.statusCode === 400,
        `Expected PluginError(400) for invalid input: ${input}`,
      );
    }

    assert.equal(validateFeishuMediaToken('imgToken_12345'), 'imgToken_12345');
    assert.throws(() => validateFeishuMediaToken('-flag'), PluginError);
    assert.throws(() => validateFeishuMediaToken('../etc/passwd'), PluginError);

    // Windows @larksuite/cli npm global install resolves native bin/lark-cli.exe without executing .cmd shims
    const winCandidates = collectLarkCliCandidates(
      {
        PATH: 'C:\\Users\\demo\\AppData\\Roaming\\npm;C:\\Tools',
        APPDATA: 'C:\\Users\\demo\\AppData\\Roaming',
        OPENTV_LARK_CLI_BIN: 'C:\\Users\\demo\\AppData\\Roaming\\npm\\lark-cli.cmd',
      },
      'win32',
    );
    assert.ok(
      winCandidates.includes(
        'C:\\Users\\demo\\AppData\\Roaming\\npm\\node_modules\\@larksuite\\cli\\bin\\lark-cli.exe',
      ),
      'Expected Windows npm global @larksuite/cli native .exe candidate',
    );
    assert.ok(
      !winCandidates.some((c) => c?.toLowerCase().endsWith('.cmd')),
      'Windows candidates must never include .cmd shims for shell-free execFile',
    );
  });

  it('parses Markdown titles, structured shots, and enforces empty/oversized guards', () => {
    const sample = `---
title: Frontmatter 标题
---
# 正文标题

## 镜头 1 雨夜开场
- 场景：霓虹灯下的雨夜长街
- 景别：广角推进
- 台词：故事从这里开始。
- 时长：6s

## 镜头 2 暗巷交接
- 场景：林夜接过神秘信号器
- 台词：别让任何人看到。
- 时长：4s
`;
    const prepared = prepareMarkdownScript({ markdown: sample });
    assert.equal(prepared.title, 'Frontmatter 标题');
    assert.equal(prepared.shots.length, 2);
    assert.equal(prepared.shots[0].title, '镜头 1 雨夜开场');
    assert.equal(prepared.shots[0].durationSec, 6);
    assert.equal(prepared.shots[0].dialogue, '故事从这里开始。');
    assert.equal(prepared.shots[1].durationSec, 4);

    assert.equal(
      extractTitleFromMarkdown('普通段落文本\n第二行', { filename: 'episode-02.md' }),
      'episode-02',
    );
    // Narrative without >= 2 explicit shot headings keeps shots empty so ScriptNode renders full editable text
    assert.equal(parseStructuredShotsFromMarkdown('# 故事大纲\n\n## 背景\n这是一段长文案。').length, 0);

    assert.throws(
      () => prepareMarkdownScript({ markdown: '   \n\t  ' }),
      (err: unknown) => err instanceof PluginError && err.code === 'PLUGIN_EMPTY_CONTENT',
    );
    assert.throws(
      () => prepareMarkdownScript({ markdown: 'a'.repeat(MAX_MARKDOWN_CHARS + 1) }),
      (err: unknown) => err instanceof PluginError && err.statusCode === 413,
    );
  });

  it('supports Mode A (mock lark-cli) check, fetch, image download, and project/canvas generation', async () => {
    const tmpRoot = await makeTempDir('opentv-plugin-cli-');
    const store = new ProjectStore(path.join(tmpRoot, 'projects'));
    await store.ensureRoot();
    const providers = new ProviderService(path.join(tmpRoot, 'config.json'));

    const cliCalls: Array<{ bin: string; args: readonly string[]; cwd?: string }> = [];
    const mockExecFile: ExecFileLike = async (bin, args, options) => {
      cliCalls.push({ bin, args, cwd: options?.cwd });
      if (args[0] === '--version') {
        return { stdout: 'lark-cli version 1.0.100\n', stderr: '' };
      }
      if (args[0] === 'auth' && args[1] === 'status') {
        return {
          stdout: JSON.stringify({
            brand: 'feishu',
            identity: 'user',
            identities: {
              user: {
                status: 'ready',
                available: true,
                userName: '测试导演',
                tokenStatus: 'valid',
                scope: 'docx:document:readonly docs:document.content:read',
              },
            },
          }),
          stderr: '',
        };
      }
      if (args[0] === 'docs' && args[1] === '+fetch') {
        return {
          stdout: JSON.stringify({
            ok: true,
            identity: 'user',
            data: {
              document: {
                document_id: 'Abcdef12345678901234',
                revision_id: 14,
                content:
                  '<title>星港惊魂 · 剧本</title>\n# 星港惊魂\n\n## 镜头 1 太空电梯\n- 场景：暴雨中的星港电梯，林夜凝望玻璃外。\n- 台词：电梯将在三十秒后停电。\n- 时长：5s\n\n## 镜头 2 神秘信号\n- 场景：陈墨发送加密坐标。\n- 台词：跳出去，接应船在下面。\n- 时长：5s\n\n<img token="imgCliToken001"/>',
                reference_map: {
                  image: {
                    img1: { token: 'imgCliToken001' },
                  },
                },
              },
            },
            _notice: { update: { message: 'new version available' } },
          }),
          stderr: '',
        };
      }
      if (args[0] === 'docs' && args[1] === '+media-download') {
        const outIdx = args.indexOf('--output');
        const outBase = args[outIdx + 1];
        assert.ok(options?.cwd, 'lark-cli +media-download must pass a temp cwd');
        assert.equal(
          path.isAbsolute(outBase),
          false,
          'lark-cli +media-download --output must be a relative path inside cwd',
        );
        await writeFile(path.join(options.cwd, `${outBase}.png`), TINY_PNG);
        return { stdout: JSON.stringify({ ok: true }), stderr: '' };
      }
      throw new Error(`Unexpected CLI invocation: ${args.join(' ')}`);
    };

    const registry = new PluginRegistry({
      store,
      providers,
      workflowProviders: MOCK_WORKFLOW_PROVIDERS,
      feishuDeps: {
        findLarkCli: async () => '/mock/bin/lark-cli',
        execFile: mockExecFile,
        env: {},
      },
    });

    const status = await registry.checkFeishuStatus();
    assert.equal(status.ok, true);
    assert.equal(status.recommendedMode, 'lark-cli');
    assert.equal(status.larkCli.installed, true);
    assert.equal(status.larkCli.loggedIn, true);
    assert.equal(status.larkCli.version, '1.0.100');
    assert.equal(status.larkCli.hasDocReadScope, true);

    const fetched = await registry.fetchFeishuDoc({
      docUrl: 'https://acme.feishu.cn/docx/Abcdef12345678901234?secretQuery=stripme',
    });
    assert.equal(fetched.mode, 'lark-cli');
    assert.equal(fetched.title, '星港惊魂 · 剧本');
    assert.equal(fetched.revisionId, 14);
    assert.deepEqual(fetched.imageTokens, ['imgCliToken001']);

    // Verify exact execFile argv passes --as user and strips query parameters
    const fetchCall = cliCalls.find((c) => c.args[0] === 'docs' && c.args[1] === '+fetch');
    assert.ok(fetchCall);
    assert.deepEqual(fetchCall.args, [
      'docs',
      '+fetch',
      '--as',
      'user',
      '--doc',
      'https://acme.feishu.cn/docx/Abcdef12345678901234',
      '--doc-format',
      'markdown',
      '--detail',
      'simple',
    ]);

    // End-to-end import into new project with entity extraction + image download
    const imported = await registry.importToProject({
      source: 'feishu',
      docUrl: 'https://acme.feishu.cn/docx/Abcdef12345678901234',
      target: 'new-project',
      projectKind: 'short-drama',
      aspectRatio: '9:16',
      nodeType: 'script',
      extractEntities: true,
      createCharacterNodes: true,
      downloadImages: true,
    });

    assert.equal(imported.project.name, '星港惊魂 · 剧本');
    assert.equal(imported.project.kind, 'short-drama');
    assert.equal(imported.node.type, 'script');
    assert.ok(imported.node.data.prompt?.includes('太空电梯'));
    assert.equal(imported.node.data.outputText, undefined, 'Imported node should not duplicate prompt into outputText');
    assert.equal(imported.node.data.scriptShots?.length, 2);
    assert.ok(imported.scriptAsset?.relativePath.startsWith('assets/scripts/'));
    assert.equal(imported.downloadedAssets.length, 1);
    assert.ok(imported.downloadedAssets[0].relativePath.startsWith('assets/images/'));
    assert.ok(imported.entities.length >= 2);
    assert.ok(imported.createdCharacterNodes.length >= 1);
    assert.ok(imported.canvas.nodes.some((n) => n.id === imported.node.id));

    // Verify media download also passes --as user explicitly
    const mediaCall = cliCalls.find((c) => c.args[0] === 'docs' && c.args[1] === '+media-download');
    assert.ok(mediaCall);
    assert.ok(mediaCall.args.includes('--as') && mediaCall.args.includes('user'));

    // Verify official lark-cli structured missing_scope error envelope is parsed cleanly
    const scopeErrRegistry = new PluginRegistry({
      store,
      providers,
      workflowProviders: MOCK_WORKFLOW_PROVIDERS,
      feishuDeps: {
        findLarkCli: async () => '/mock/bin/lark-cli',
        execFile: async (_bin, args) => {
          if (args[0] === 'auth') {
            return {
              stdout: JSON.stringify({
                identities: { user: { available: true, status: 'ready', tokenStatus: 'valid' } },
              }),
              stderr: '',
            };
          }
          const err = Object.assign(new Error('Command failed'), {
            stderr: JSON.stringify({
              ok: false,
              identity: 'user',
              error: {
                type: 'authorization',
                subtype: 'missing_scope',
                code: 99991679,
                message: 'Missing required scope',
                missing_scopes: ['docx:document:readonly'],
                hint: 'Run `lark-cli auth login --domain docs`',
              },
            }),
          });
          throw err;
        },
        env: {},
      },
    });
    await assert.rejects(
      () =>
        scopeErrRegistry.fetchFeishuDoc({
          docUrl: 'https://acme.feishu.cn/docx/Abcdef12345678901234',
          mode: 'lark-cli',
        }),
      (err: unknown) =>
        err instanceof PluginError &&
        err.code === 'FEISHU_CLI_MISSING_SCOPE' &&
        err.statusCode === 401 &&
        err.message.includes('docx:document:readonly') &&
        err.message.includes('lark-cli auth login --domain docs'),
    );
  });

  it('supports Mode B (mock Feishu OpenAPI), credential redaction, wiki resolution, fallback, REST API, and MCP tool', async () => {
    const tmpRoot = await makeTempDir('opentv-plugin-openapi-');
    const projectsDir = path.join(tmpRoot, 'projects');
    const configPath = path.join(tmpRoot, 'config.json');
    const templatesPath = path.join(tmpRoot, 'templates.json');

    const mockApi = await startMockFeishuOpenApi({
      expectedAppId: 'cli_test_app_123',
      expectedAppSecret: 'super-secret-feishu-key-987654',
    });

    const feishuDeps: FeishuPluginDeps = {
      findLarkCli: async () => undefined, // Simulate machine without lark-cli
      openApiOriginOverride: mockApi.origin,
      env: {},
    };

    const handle = await createServer({
      port: 0,
      host: '127.0.0.1',
      projectsDir,
      configPath,
      templatesPath,
      enableWatcher: false,
      feishuDeps,
    });

    try {
      const { url } = await handle.listen(0, '127.0.0.1');

      // 1. GET /api/plugins lists all 3 active plugins
      const listRes = await fetch(`${url}/api/plugins?check=true`);
      assert.equal(listRes.status, 200);
      const listJson = (await listRes.json()) as {
        plugins: Array<{ id: string; status: string; feishuStatus?: { ok: boolean } }>;
      };
      assert.equal(listJson.plugins.length, 3);
      for (const p of listJson.plugins) {
        assert.equal(p.status, 'active', `Expected plugin ${p.id} to be active`);
      }
      const feishuPlugin = listJson.plugins.find((p) => p.id === 'feishu-doc-importer');
      assert.equal(feishuPlugin?.feishuStatus?.ok, false);

      // 2. Save OpenAPI credentials via PUT /api/plugins/feishu/config & verify secret redaction
      const saveRes = await fetch(`${url}/api/plugins/feishu/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appId: 'cli_test_app_123',
          appSecret: 'super-secret-feishu-key-987654',
          apiBase: 'feishu',
          preferredMode: 'auto',
        }),
      });
      assert.equal(saveRes.status, 200);
      const saveText = await saveRes.text();
      assert.ok(!saveText.includes('super-secret-feishu-key-987654'), 'API response must never echo appSecret');
      const saveJson = JSON.parse(saveText) as {
        config: { configured: boolean; hasAppSecret: boolean; appSecretPreview?: string; appId?: string };
      };
      assert.equal(saveJson.config.configured, true);
      assert.equal(saveJson.config.hasAppSecret, true);
      assert.equal(saveJson.config.appId, 'cli_test_app_123');
      assert.ok(saveJson.config.appSecretPreview?.includes('...'));

      // Verify config file permissions are restricted (0o600) on POSIX
      if (process.platform !== 'win32') {
        const cfgStat = await stat(configPath);
        assert.equal(cfgStat.mode & 0o777, 0o600);
      }

      // 3. POST /api/plugins/feishu/check with verifyOpenApi=true succeeds without leaking secrets
      const checkRes = await fetch(`${url}/api/plugins/feishu/check`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ verifyOpenApi: true }),
      });
      assert.equal(checkRes.status, 200);
      const checkText = await checkRes.text();
      assert.ok(!checkText.includes('super-secret-feishu-key-987654'));
      assert.ok(!checkText.includes('t-mock-tenant-access-token'));
      const checkJson = JSON.parse(checkText) as {
        ok: boolean;
        recommendedMode: string;
        openApi: { verified?: boolean };
      };
      assert.equal(checkJson.ok, true);
      assert.equal(checkJson.recommendedMode, 'openapi');
      assert.equal(checkJson.openApi.verified, true);

      // 4. POST /api/plugins/feishu/fetch reads /wiki/<token> via OpenAPI blocks -> Markdown
      const fetchRes = await fetch(`${url}/api/plugins/feishu/fetch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          docUrl: 'https://acme.feishu.cn/wiki/WikNodeToken1234567890',
        }),
      });
      assert.equal(fetchRes.status, 200);
      const fetchJson = (await fetchRes.json()) as {
        document: {
          mode: string;
          docType: string;
          docToken: string;
          title: string;
          markdown: string;
          imageTokens?: string[];
        };
      };
      assert.equal(fetchJson.document.mode, 'openapi');
      assert.equal(fetchJson.document.docType, 'wiki');
      assert.equal(fetchJson.document.docToken, 'DoxResolvedFromWiki1234');
      assert.equal(fetchJson.document.title, '长安霓虹夜 · 第一集');
      assert.ok(fetchJson.document.markdown.includes('## 镜头 1 朱雀街雨夜'));
      assert.deepEqual(fetchJson.document.imageTokens, ['imgTokenFeishu001']);

      // 5. Blocks failure falls back cleanly to raw_content
      mockApi.setBlocksFail(true);
      const fallbackRes = await fetch(`${url}/api/plugins/feishu/fetch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          docUrl: 'https://acme.feishu.cn/wiki/WikNodeToken1234567890',
        }),
      });
      assert.equal(fallbackRes.status, 200);
      const fallbackJson = (await fallbackRes.json()) as { document: { markdown: string } };
      assert.ok(fallbackJson.document.markdown.includes('Raw Fallback'));
      mockApi.setBlocksFail(false);

      // 6. Unsupported wiki node (e.g. slides) is rejected with 400
      const slideRes = await fetch(`${url}/api/plugins/feishu/fetch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          docUrl: 'https://acme.feishu.cn/wiki/WikSlideToken123456789',
        }),
      });
      assert.equal(slideRes.status, 400);

      // 7. Import via MCP tool `opentv_import_feishu_doc` into a new project
      const mcpRes = await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: randomUUID(),
          method: 'tools/call',
          params: {
            name: 'opentv_import_feishu_doc',
            arguments: {
              docUrl: 'https://acme.feishu.cn/wiki/WikNodeToken1234567890',
              projectKind: 'comic-drama',
              aspectRatio: '16:9',
              nodeType: 'script',
              downloadImages: true,
              extractEntities: false,
            },
          },
        }),
      });
      assert.equal(mcpRes.status, 200);
      const mcpBody = (await mcpRes.json()) as {
        result?: {
          isError?: boolean;
          structuredContent?: {
            ok: boolean;
            project: { id: string; name: string; kind: string };
            canvasId: string;
            node: { id: string; type: string; data: { scriptShots?: unknown[] } };
            downloadedAssetCount: number;
          };
        };
      };
      assert.notEqual(mcpBody.result?.isError, true);
      const sc = mcpBody.result!.structuredContent!;
      assert.equal(sc.ok, true);
      assert.equal(sc.project.kind, 'comic-drama');
      assert.equal(sc.node.type, 'script');
      assert.equal(sc.node.data.scriptShots?.length, 2);
      assert.equal(sc.downloadedAssetCount, 1);

      // 8. Import Markdown into the SAME existing project canvas (appends node without overwriting)
      const mdImportRes = await fetch(`${url}/api/plugins/import-to-project`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: 'markdown',
          title: '第二集补充旁白',
          markdown: '# 第二集补充旁白\n\n苏岚在天台遥望远方霓虹。',
          target: 'existing-project',
          projectId: sc.project.id,
          canvasId: sc.canvasId,
          nodeType: 'text',
          extractEntities: false,
        }),
      });
      assert.equal(mdImportRes.status, 200);
      const mdImportJson = (await mdImportRes.json()) as {
        canvas: { nodes: Array<{ id: string; type: string; position: { y: number } }> };
        node: { id: string; type: string; data: { prompt?: string; outputText?: string } };
      };
      assert.equal(mdImportJson.node.type, 'text');
      assert.equal(mdImportJson.node.data.outputText, undefined);
      assert.ok(mdImportJson.node.data.prompt?.includes('苏岚'));
      assert.equal(mdImportJson.canvas.nodes.length, 2);
      assert.ok(mdImportJson.canvas.nodes[1].position.y > mdImportJson.canvas.nodes[0].position.y);

      // 8b. Pre-fetched Feishu markdown + auto mode + downloadImages resolves OpenAPI & reuses one tenant token
      const tokenCallsBefore = mockApi.requests.filter((r) =>
        r.path.includes('/tenant_access_token/internal'),
      ).length;
      const prefetchedImport = await fetch(`${url}/api/plugins/import-to-project`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: 'feishu',
          title: '预拉取多图剧本',
          markdown: '# 预拉取多图剧本\n\n正文内容',
          feishuMode: 'auto',
          imageTokens: ['imgTokenFeishu001', 'imgTokenFeishu001'],
          downloadImages: true,
          target: 'new-project',
          extractEntities: false,
        }),
      });
      assert.equal(prefetchedImport.status, 201);
      const prefetchedJson = (await prefetchedImport.json()) as {
        downloadedAssets: unknown[];
        document: { mode: string };
      };
      assert.equal(prefetchedJson.document.mode, 'openapi');
      assert.equal(prefetchedJson.downloadedAssets.length, 2);
      const tokenCallsAfter = mockApi.requests.filter((r) =>
        r.path.includes('/tenant_access_token/internal'),
      ).length;
      assert.equal(
        tokenCallsAfter - tokenCallsBefore,
        1,
        'Multi-image OpenAPI download should acquire tenant_access_token only once per import',
      );

      // 8c. Malformed JSON / non-object bodies / wrong field types return HTTP 400 (never 500)
      for (const [endpoint, method, payload] of [
        ['/api/plugins/feishu/config', 'PUT', 'null'],
        ['/api/plugins/feishu/config', 'PUT', '[]'],
        ['/api/plugins/feishu/config', 'PUT', JSON.stringify({ appId: 12345 })],
        ['/api/plugins/feishu/config', 'PUT', JSON.stringify({ appSecret: 99999 })],
        ['/api/plugins/feishu/fetch', 'POST', 'null'],
        ['/api/plugins/feishu/fetch', 'POST', JSON.stringify({ docUrl: 123 })],
        ['/api/plugins/import-to-project', 'POST', 'null'],
        ['/api/plugins/import-to-project', 'POST', JSON.stringify({ source: 'markdown', target: 'existing-project', projectId: 123, markdown: 'hi' })],
      ] as const) {
        const badRes = await fetch(`${url}${endpoint}`, {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: payload,
        });
        assert.equal(badRes.status, 400, `Expected 400 for ${method} ${endpoint} body=${payload}`);
      }

      // 8d. Short 9–10 char appSecret must be fully masked (never leak all characters in preview)
      for (const shortSecret of ['123456789', '1234567890']) {
        const shortSave = await fetch(`${url}/api/plugins/feishu/config`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ appId: 'cli_test_app_123', appSecret: shortSecret }),
        });
        assert.equal(shortSave.status, 200);
        const shortJson = (await shortSave.json()) as { config: { appSecretPreview?: string } };
        assert.equal(shortJson.config.appSecretPreview, '••••••');
      }

      // 9. Bad secret error response redacts the bad secret
      const badSave = await fetch(`${url}/api/plugins/feishu/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appId: 'cli_test_app_123',
          appSecret: 'wrong-secret-never-leak-7777',
        }),
      });
      assert.equal(badSave.status, 200);
      const badCheck = await fetch(`${url}/api/plugins/feishu/check`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ verifyOpenApi: true }),
      });
      const badCheckText = await badCheck.text();
      assert.ok(!badCheckText.includes('wrong-secret-never-leak-7777'));
      const badCheckJson = JSON.parse(badCheckText) as { openApi: { verified?: boolean } };
      assert.equal(badCheckJson.openApi.verified, false);

      // 10. Clear secret removes it from config.json
      const clearRes = await fetch(`${url}/api/plugins/feishu/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clearAppSecret: true }),
      });
      assert.equal(clearRes.status, 200);
      const clearedJson = (await clearRes.json()) as {
        config: { configured: boolean; hasAppSecret: boolean };
      };
      assert.equal(clearedJson.config.configured, false);
      assert.equal(clearedJson.config.hasAppSecret, false);
      const diskCfg = await readFile(configPath, 'utf8');
      assert.ok(!diskCfg.includes('wrong-secret-never-leak-7777'));
    } finally {
      await handle.close();
      await mockApi.close();
    }
  });

  it('auto-mode falls back from failed lark-cli to configured OpenAPI with a non-fatal warning', async () => {
    const tmpRoot = await makeTempDir('opentv-plugin-fallback-');
    const store = new ProjectStore(path.join(tmpRoot, 'projects'));
    await store.ensureRoot();
    const providers = new ProviderService(path.join(tmpRoot, 'config.json'));
    await providers.updateFeishuPluginConfig({
      appId: 'cli_fallback_app',
      appSecret: 'fallback-secret-123456',
      apiBase: 'feishu',
      preferredMode: 'auto',
    });

    const mockApi = await startMockFeishuOpenApi({
      expectedAppId: 'cli_fallback_app',
      expectedAppSecret: 'fallback-secret-123456',
    });

    try {
      const registry = new PluginRegistry({
        store,
        providers,
        workflowProviders: MOCK_WORKFLOW_PROVIDERS,
        feishuDeps: {
          findLarkCli: async () => '/mock/bin/lark-cli',
          execFile: async (_bin, args) => {
            if (args[0] === '--version') return { stdout: '1.0.100', stderr: '' };
            if (args[0] === 'auth') {
              return {
                stdout: JSON.stringify({
                  identities: { user: { available: true, status: 'ready', tokenStatus: 'valid' } },
                }),
                stderr: '',
              };
            }
            throw new Error('CLI token expired during fetch');
          },
          openApiOriginOverride: mockApi.origin,
          env: {},
        },
      });

      const doc = await registry.fetchFeishuDoc({
        docUrl: 'https://acme.feishu.cn/wiki/WikNodeToken1234567890',
      });
      assert.equal(doc.mode, 'openapi');
      assert.ok(doc.warnings?.some((w) => w.includes('fell back to OpenAPI')));

      // Verify media download failures redact secrets/tokens in warnings and paired env credentials never cross-mix
      const secretProviders = new ProviderService(path.join(tmpRoot, 'env-mix-config.json'));
      const envMap = {
        FEISHU_APP_ID: 'cli_env_app_001',
        FEISHU_APP_SECRET: 'env-only-secret-never-mix-9999',
      };
      await secretProviders.updateFeishuPluginConfig({ appId: 'cli_other_app_002' }, envMap);
      const isolated = await secretProviders.getFeishuPluginConfigInternal(envMap);
      assert.equal(isolated.appId, 'cli_other_app_002');
      assert.equal(isolated.appSecret, undefined, 'Stored appId must not mix with unrelated env appSecret');
      assert.equal(isolated.source, 'config');

      const leakRegistry = new PluginRegistry({
        store,
        providers,
        workflowProviders: MOCK_WORKFLOW_PROVIDERS,
        feishuDeps: {
          findLarkCli: async () => '/mock/bin/lark-cli',
          execFile: async (_bin, args) => {
            if (args[0] === 'docs' && args[1] === '+media-download') {
              throw new Error('download failed with Bearer tok-leak-xyz and app_secret=fallback-secret-123456');
            }
            return { stdout: '{}', stderr: '' };
          },
          env: {},
        },
      });
      const leakImport = await leakRegistry.importToProject({
        source: 'feishu',
        title: '脱敏测试剧本',
        markdown: '# 脱敏测试剧本\n\n正文',
        feishuMode: 'lark-cli',
        imageTokens: ['imgCliFailToken1'],
        downloadImages: true,
        target: 'new-project',
        extractEntities: false,
      });
      const joinedWarnings = leakImport.document.warnings.join(' ');
      assert.ok(joinedWarnings.includes('Skipped Feishu image #1'));
      assert.ok(!joinedWarnings.includes('tok-leak-xyz'));
      assert.ok(!joinedWarnings.includes('fallback-secret-123456'));
    } finally {
      await mockApi.close();
    }
  });

  it('passes headless Chrome /plugins smoke test (active cards, Feishu preview, Markdown import -> canvas)', async (t) => {
    const indexPath = path.join(WEB_DIST_DIR, 'index.html');
    if (!existsSync(indexPath) || !existsSync(CHROME_PATH)) {
      t.skip('Requires built web/dist and local Chrome binary');
      return;
    }

    const tmpRoot = await makeTempDir('opentv-plugin-e2e-');
    const handle = await createServer({
      port: 0,
      host: '127.0.0.1',
      projectsDir: path.join(tmpRoot, 'projects'),
      configPath: path.join(tmpRoot, 'config.json'),
      templatesPath: path.join(tmpRoot, 'templates.json'),
      webDistDir: WEB_DIST_DIR,
      enableWatcher: false,
      feishuDeps: {
        findLarkCli: async () => '/mock/bin/lark-cli',
        execFile: async (_bin, args) => {
          if (args[0] === '--version') return { stdout: '1.0.100', stderr: '' };
          if (args[0] === 'auth') {
            return {
              stdout: JSON.stringify({
                brand: 'feishu',
                identity: 'user',
                identities: {
                  user: {
                    available: true,
                    status: 'ready',
                    userName: 'Smoke Director',
                    tokenStatus: 'valid',
                    scope: 'docx:document:readonly',
                  },
                },
              }),
              stderr: '',
            };
          }
          if (args[0] === 'docs' && args[1] === '+fetch') {
            return {
              stdout: JSON.stringify({
                ok: true,
                data: {
                  document: {
                    document_id: 'SmokeDocToken12345678',
                    content:
                      '# 飞书实测剧本：雨夜追光\n\n## 镜头 1 霓虹天台\n- 场景：林夜站在高楼边缘俯瞰霓虹雨城。\n- 台词：时间到了。\n\n## 镜头 2 光束冲天\n- 场景：远方信号塔点亮金色光柱。\n- 台词：行动开始。',
                  },
                },
              }),
              stderr: '',
            };
          }
          if (args[0] === 'base' && args[1] === '+base-get') {
            return { stdout: JSON.stringify({ ok: true, data: { name: '赛博长安分镜表' } }), stderr: '' };
          }
          if (args[0] === 'base' && args[1] === '+table-list') {
            return {
              stdout: JSON.stringify({
                ok: true,
                data: { tables: [{ table_id: 'tblStoryboard01', name: '第1集分镜' }] },
              }),
              stderr: '',
            };
          }
          if (args[0] === 'base' && args[1] === '+record-list') {
            return {
              stdout: JSON.stringify({
                ok: true,
                data: {
                  fields: ['镜号', '画面描述', '景别', '台词', '时长'],
                  data: [
                    ['S1', '朱雀大街暴雨全息灯笼闪烁', '远景推进', '今夜长安城不眠。', '5s'],
                    ['S2', '剑客转身拔剑霓虹倒映刀锋', '特写', '来者何人？', '4s'],
                  ],
                },
              }),
              stderr: '',
            };
          }
          return { stdout: '{}', stderr: '' };
        },
        env: {},
      },
    });

    const browser = await puppeteer.launch({
      executablePath: CHROME_PATH,
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu'],
    });

    const pageErrors: string[] = [];
    const http500s: string[] = [];

    try {
      const { url } = await handle.listen(0, '127.0.0.1');
      const page = await browser.newPage();
      await page.setViewport({ width: 1366, height: 900 });
      page.on('pageerror', (err) => pageErrors.push(err instanceof Error ? err.message : String(err)));
      page.on('response', (res) => {
        if (res.status() >= 500) http500s.push(`${res.status()} ${res.url()}`);
      });

      // 1. Load /plugins and verify both document plugins are Active (no upcoming badges)
      await page.goto(`${url}/plugins`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForSelector('[data-testid="plugins-view"]', { timeout: 10_000 });
      await page.waitForSelector('[data-testid="plugin-importer-workbench"]', { timeout: 10_000 });

      const feishuStatusBadge = await page.$eval(
        '[data-testid="plugin-status-feishu-doc-importer"]',
        (el) => (el.textContent || '').trim(),
      );
      const mdStatusBadge = await page.$eval(
        '[data-testid="plugin-status-web-markdown-importer"]',
        (el) => (el.textContent || '').trim(),
      );
      assert.match(feishuStatusBadge, /已启用|Active/);
      assert.match(mdStatusBadge, /已启用|Active/);

      // Enforce zero raw native <button> without data-odui-component inside /plugins
      const rawButtonCount = await page.evaluate(
        () => document.querySelectorAll('[data-testid="plugins-view"] button:not([data-odui-component])').length,
      );
      assert.equal(rawButtonCount, 0, 'Expected 0 raw native <button> elements inside PluginsView');

      // 2. Fetch Feishu Bitable storyboard table preview in Workbench
      await page.type(
        '[data-testid="feishu-doc-url-input"]',
        'https://acme.feishu.cn/base/SmokeBaseToken123456?table=tblStoryboard01',
      );
      await page.click('[data-testid="feishu-fetch-btn"]');
      await page.waitForSelector('[data-testid="feishu-table-preview"]', { timeout: 10_000 });
      const previewTitle = await page.$eval(
        '[data-testid="feishu-preview-title"]',
        (el) => (el as HTMLInputElement).value,
      );
      assert.equal(previewTitle, '赛博长安分镜表 · 第1集分镜');

      // 3. Open LibTV-style Plugin Detail Modal, check 0 raw buttons, click task example -> opens canvas with prefilled Feishu chip!
      await page.click('[data-testid="plugin-action-feishu-use"]');
      await page.waitForSelector('[data-testid="plugin-detail-modal"]', { timeout: 5_000 });
      const modalRawBtns = await page.evaluate(
        () => document.querySelectorAll('[data-testid="plugin-detail-modal"] button:not([data-odui-component])').length,
      );
      assert.equal(modalRawBtns, 0, 'Expected 0 raw native <button> elements inside PluginDetailModal');

      await page.click('[data-testid="plugin-example-feishu-storyboard-table"]');
      await page.waitForSelector('[data-testid="agent-plugin-chip-feishu-doc-importer"]', { timeout: 15_000 });
      const agentCanvasPath = await page.evaluate(() => window.location.pathname);
      assert.match(agentCanvasPath, /^\/projects\/[^/]+\/canvas\/[^/]+$/);
      const prefilledPrompt = await page.$eval(
        '[data-testid="agent-composer-textarea"]',
        (el) => (el as HTMLTextAreaElement).value,
      );
      assert.ok(prefilledPrompt.length > 10, 'Task example should pre-fill composer prompt without auto-sending');

      // 4. Remove Feishu chip, then re-attach via bottom-left "+" plugin menu
      await page.click('[data-testid="agent-plugin-chip-remove-feishu-doc-importer"]');
      const removedChip = await page.$('[data-testid="agent-plugin-chip-feishu-doc-importer"]');
      assert.equal(removedChip, null);

      await page.click('[data-testid="agent-plus-btn"]');
      await page.waitForSelector('[data-testid="agent-plus-menu"]', { timeout: 5_000 });
      await page.click('[data-testid="agent-plus-plugin-feishu"]');
      await page.waitForSelector('[data-testid="agent-plugin-chip-feishu-doc-importer"]', { timeout: 5_000 });

      // 5. Return to /plugins via "+" -> "Manage Plugins", click Use -> Use Now -> reuses the open project!
      const openedCanvasProjectId = agentCanvasPath.split('/')[2];
      await page.click('[data-testid="agent-plus-btn"]');
      await page.waitForSelector('[data-testid="agent-plus-manage-plugins"]', { timeout: 5_000 });
      await page.click('[data-testid="agent-plus-manage-plugins"]');
      await page.waitForSelector('[data-testid="plugin-importer-workbench"]', { timeout: 10_000 });

      await page.click('[data-testid="plugin-action-feishu-use"]');
      await page.waitForSelector('[data-testid="plugin-detail-modal"]', { timeout: 5_000 });
      await page.click('[data-testid="plugin-detail-use-now"]');
      await page.waitForSelector('[data-testid="agent-plugin-chip-feishu-doc-importer"]', { timeout: 10_000 });
      const reusedPath = await page.evaluate(() => window.location.pathname);
      assert.equal(
        reusedPath.split('/')[2],
        openedCanvasProjectId,
        'Using plugin from /plugins should reuse the currently open project tab',
      );

      // Go back to /plugins and import Markdown sample script -> creates canvas node
      await page.click('[data-testid="agent-plus-btn"]');
      await page.waitForSelector('[data-testid="agent-plus-manage-plugins"]', { timeout: 5_000 });
      await page.click('[data-testid="agent-plus-manage-plugins"]');
      await page.waitForSelector('[data-testid="plugin-importer-workbench"]', { timeout: 10_000 });

      await page.click('[data-testid="importer-tab-markdown"]');
      await page.waitForSelector('[data-testid="markdown-importer-panel"]', { timeout: 5_000 });
      await page.click('[data-testid="markdown-sample-btn"]');
      await page.click('[data-testid="import-extract-entities-checkbox"]');
      await page.click('[data-testid="plugin-import-submit-btn"]');

      await page.waitForSelector('.react-flow__node', { timeout: 15_000 });
      const canvasPath = await page.evaluate(() => window.location.pathname);
      assert.match(canvasPath, /^\/projects\/[^/]+\/canvas\/[^/]+$/);
      const nodeText = await page.$eval('.react-flow__node', (el) => el.textContent || '');
      assert.ok(nodeText.includes('霓虹雨夜') || nodeText.includes('Neon Rain'));

      assert.equal(pageErrors.length, 0, `Uncaught page errors: ${pageErrors.join('\n')}`);
      assert.equal(http500s.length, 0, `Unexpected HTTP 500s: ${http500s.join('\n')}`);
    } finally {
      await browser.close();
      await handle.close();
    }
  });

  it('supports P1 Bitable & Sheets read-only import (CLI + OpenAPI), 4-state CLI readiness, and P0 Native Agent Feishu tools', async () => {
    // 1. 4-state lark-cli setup guidance detection
    const notInstalled = await checkLarkCliStatus({
      findLarkCli: async () => undefined,
      env: {},
    });
    assert.equal(notInstalled.setupState, 'not_installed');
    assert.equal(notInstalled.recommendedCommand, 'npx @larksuite/cli@latest install');

    const notConfigured = await checkLarkCliStatus({
      findLarkCli: async () => '/usr/local/bin/lark-cli',
      execFile: async (_bin, args) => {
        if (args[0] === '--version') return { stdout: '1.0.101', stderr: '' };
        return {
          stdout: JSON.stringify({
            ok: false,
            configured: false,
            error: { message: 'App not configured; run lark-cli config init --new' },
          }),
          stderr: '',
        };
      },
      env: {},
    });
    assert.equal(notConfigured.setupState, 'not_configured');
    assert.equal(notConfigured.recommendedCommand, 'lark-cli config init --new');

    const missingScope = await checkLarkCliStatus({
      findLarkCli: async () => '/usr/local/bin/lark-cli',
      execFile: async (_bin, args) => {
        if (args[0] === '--version') return { stdout: '1.0.101', stderr: '' };
        return {
          stdout: JSON.stringify({
            identities: {
              user: {
                available: true,
                status: 'ready',
                userName: 'Alice',
                tokenStatus: 'valid',
                scope: 'bitable:app:readonly sheets:spreadsheet:readonly',
              },
            },
          }),
          stderr: '',
        };
      },
      env: {},
    });
    assert.equal(missingScope.setupState, 'missing_scope');
    assert.equal(missingScope.recommendedCommand, 'lark-cli auth login --domain docs');
    assert.equal(missingScope.hasDocReadScope, false);
    assert.equal(missingScope.hasBaseReadScope, true);
    assert.equal(missingScope.hasSheetsReadScope, true);

    // 2. renderFeishuTableToMarkdown: rich cell normalization + storyboard & general GFM table modes
    const storyboardMd = renderFeishuTableToMarkdown({
      kind: 'base',
      title: '测试分镜总表',
      tableName: '第1集',
      columns: ['镜号', '画面描述', '台词', '角色', '时长'],
      rows: [
        {
          镜号: 'S1',
          画面描述: [
            { type: 'text', text: '雨夜天台，' },
            { type: 'text', text: '霓虹闪烁' },
          ],
          台词: { value: '时间到了。' },
          角色: [{ name: '林夜' }, { name: '苏岚' }],
          时长: 6,
        },
        {
          镜号: 'S2',
          画面描述: '暗巷追逐镜头',
          台词: '快跑！',
          角色: ['林夜'],
          时长: '4s',
        },
      ],
    });
    assert.equal(storyboardMd.shotsPreviewCount, 2);
    assert.ok(!storyboardMd.markdown.includes('[object Object]'));
    assert.ok(storyboardMd.markdown.includes('林夜, 苏岚'));
    assert.ok(storyboardMd.markdown.includes('## 镜头 1 S1'));

    const genericTableMd = renderFeishuTableToMarkdown({
      kind: 'sheets',
      title: '素材需求清单',
      columns: ['素材名', '备注', '备注', '__proto__'],
      rows: [
        { 素材名: '赛博天台背景', 备注: '主景', '备注 (2)': 'P0', __proto__: { polluted: true } } as Record<string, unknown>,
      ],
    });
    assert.equal(genericTableMd.shotsPreviewCount, 0);
    assert.ok(genericTableMd.markdown.includes('| 素材名 | 备注 | 备注 (2) | __proto__ |'));
    assert.equal(({} as Record<string, unknown>).polluted, undefined);

    // 3. Mock OpenAPI server serving Bitable (/base/), Sheets (/sheets/ with bounded A1 range), and Wiki->Bitable
    const openApiSheetValuePaths: string[] = [];
    const apiServer = createHttpServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname === '/open-apis/auth/v3/tenant_access_token/internal') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 0, tenant_access_token: 't-table-token-123' }));
        return;
      }
      if (url.pathname === '/open-apis/wiki/v2/spaces/get_node') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            code: 0,
            data: {
              node: {
                obj_type: 'bitable',
                obj_token: 'BasWikiTarget12345678',
                title: 'Wiki内嵌分镜多维表',
              },
            },
          }),
        );
        return;
      }
      if (url.pathname === '/open-apis/bitable/v1/apps/BasWikiTarget12345678') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 0, data: { app: { name: 'Wiki内嵌分镜多维表' } } }));
        return;
      }
      if (url.pathname === '/open-apis/bitable/v1/apps/BasWikiTarget12345678/tables') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 0, data: { items: [{ table_id: 'tblMain01', name: '分镜表' }] } }));
        return;
      }
      if (url.pathname === '/open-apis/bitable/v1/apps/BasWikiTarget12345678/tables/tblMain01/records') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            code: 0,
            data: {
              total: 2,
              items: [
                { record_id: 'rec1', fields: { 镜号: '1', 画面: '远景城市全景', 台词: '开场旁白' } },
                { record_id: 'rec2', fields: { 镜号: '2', 画面: '主角特写抬头', 台词: '行动吧' } },
              ],
            },
          }),
        );
        return;
      }
      if (url.pathname === '/open-apis/sheets/v3/spreadsheets/ShtOpenApi12345678') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 0, data: { spreadsheet: { title: '短剧电子表格' } } }));
        return;
      }
      if (url.pathname === '/open-apis/sheets/v3/spreadsheets/ShtOpenApi12345678/sheets/query') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            code: 0,
            data: {
              sheets: [
                { sheet_id: 'shHidden', title: '隐藏草稿', hidden: true, resource_type: 'sheet' },
                { sheet_id: 'shBitable', title: '内嵌多维表', hidden: false, resource_type: 'bitable' },
                {
                  sheet_id: 'sh01',
                  title: '分镜Sheet',
                  hidden: false,
                  resource_type: 'sheet',
                  grid_properties: { row_count: 500, column_count: 10 },
                },
              ],
            },
          }),
        );
        return;
      }
      if (url.pathname.startsWith('/open-apis/sheets/v2/spreadsheets/ShtOpenApi12345678/values/')) {
        openApiSheetValuePaths.push(decodeURIComponent(url.pathname));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            code: 0,
            data: {
              valueRange: {
                values: [
                  ['Shot', 'Scene', 'Dialogue', 'Duration'],
                  ['1', 'Cyber alley rain', 'It starts tonight.', '5s'],
                  ['2', 'Rooftop neon glow', 'Move now.', '4s'],
                ],
              },
            },
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end('{}');
    });

    await new Promise<void>((resolve) => apiServer.listen(0, '127.0.0.1', resolve));
    const apiOrigin = `http://127.0.0.1:${(apiServer.address() as AddressInfo).port}`;

    const tmpRoot = await makeTempDir('opentv-p0-p1-feishu-');
    const cliInvocations: string[][] = [];
    const handle = await createServer({
      port: 0,
      host: '127.0.0.1',
      projectsDir: path.join(tmpRoot, 'projects'),
      configPath: path.join(tmpRoot, 'config.json'),
      templatesPath: path.join(tmpRoot, 'templates.json'),
      enableWatcher: false,
      feishuDeps: {
        openApiOriginOverride: apiOrigin,
        findLarkCli: async () => '/usr/local/bin/lark-cli',
        execFile: async (_bin, args) => {
          cliInvocations.push([...args]);
          if (args[0] === '--version') return { stdout: '1.0.101', stderr: '' };
          if (args[0] === 'auth') {
            return {
              stdout: JSON.stringify({
                brand: 'feishu',
                identities: {
                  user: {
                    available: true,
                    status: 'ready',
                    userName: 'Director Gao',
                    tokenStatus: 'valid',
                    scope: 'docx:document:readonly bitable:app:readonly sheets:spreadsheet:readonly',
                  },
                },
              }),
              stderr: '',
            };
          }
          if (args[0] === 'docs' && args[1] === '+fetch') {
            // Simulate non-docx wiki node failing on docs +fetch
            return {
              stdout: JSON.stringify({
                ok: false,
                error: { type: 'validation', message: 'wiki node is not a docx document' },
              }),
              stderr: '',
            };
          }
          if (args[0] === 'wiki' && args[1] === '+node-get') {
            return {
              stdout: JSON.stringify({
                ok: true,
                data: {
                  node: {
                    obj_type: 'bitable',
                    obj_token: 'BasCliWiki1234567890',
                    title: 'Wiki多维分镜表',
                  },
                },
              }),
              stderr: '',
            };
          }
          if (args[0] === 'base' && args[1] === '+base-get') {
            return { stdout: JSON.stringify({ ok: true, data: { name: 'CLI分镜多维表' } }), stderr: '' };
          }
          if (args[0] === 'base' && args[1] === '+table-list') {
            return {
              stdout: JSON.stringify({
                ok: true,
                data: { tables: [{ table_id: 'tblShotCli01', name: '第1集' }] },
              }),
              stderr: '',
            };
          }
          if (args[0] === 'base' && args[1] === '+record-list') {
            return {
              stdout: JSON.stringify({
                ok: true,
                data: {
                  fields: ['镜号', '画面描述', '台词', '备注', '备注'],
                  data: [
                    ['S1', '霓虹高楼远景', '开场旁白', 'A', 'B'],
                    ['S2', '主角转身特写', '出发', 'C', 'D'],
                  ],
                },
              }),
              stderr: '',
            };
          }
          if (args[0] === 'sheets' && args[1] === '+workbook-info') {
            return {
              stdout: JSON.stringify({
                ok: true,
                data: {
                  title: 'CLI电子表格',
                  sheets: [
                    { sheet_id: 'sHidden', sheet_name: '隐藏页', is_hidden: true, resource_type: 'sheet' },
                    { sheet_id: 'sBitable', title: '内嵌表', is_hidden: false, resource_type: 'bitable' },
                    { sheet_id: 's1', sheet_name: '主分镜', is_hidden: false, resource_type: 'sheet' },
                  ],
                },
              }),
              stderr: '',
            };
          }
          if (args[0] === 'sheets' && args[1] === '+table-get') {
            // Exact official lark-cli pandas-split schema: columns: string[], data: unknown[][]
            return {
              stdout: JSON.stringify({
                ok: true,
                data: {
                  sheets: [
                    {
                      name: '主分镜',
                      columns: ['镜号', '画面描述', '台词', '备注', '备注'],
                      data: [
                        ['1', '高塔霓虹远景', '第一句台词', '备注A', '备注B'],
                        ['2', '人物推镜特写', '第二句台词', '备注C', '备注D'],
                      ],
                      truncated: true,
                      truncation_warning: 'Reached preview cell cap',
                    },
                  ],
                },
              }),
              stderr: '',
            };
          }
          return { stdout: '{}', stderr: '' };
        },
        env: {
          FEISHU_APP_ID: 'cli_table_app',
          FEISHU_APP_SECRET: 'sec_table_secret_value_999',
        },
      },
    });

    try {
      // Verify CLI Sheets fetch parses REAL `sheet.data` schema, skips is_hidden & bitable tabs, disambiguates duplicate cols, and surfaces truncation warnings
      const cliSheet = await handle.pluginRegistry.fetchFeishuDoc({
        docUrl: 'https://acme.feishu.cn/sheets/ShtCliDemo12345678',
        mode: 'lark-cli',
      });
      assert.equal(cliSheet.docType, 'sheets');
      assert.equal(cliSheet.mode, 'lark-cli');
      assert.equal(cliSheet.shotsPreviewCount, 2);
      assert.equal(cliSheet.tablePreview?.tableId, 's1');
      assert.equal(cliSheet.tablePreview?.tableName, '主分镜');
      assert.equal(cliSheet.tablePreview?.rowCount, 2);
      assert.equal(cliSheet.tablePreview?.truncated, true);
      assert.ok(cliSheet.warnings?.some((w) => w.includes('Reached preview cell cap')));
      assert.ok(cliSheet.markdown.includes('备注 (2)'));
      assert.ok(cliInvocations.some((a) => a[0] === 'sheets' && a[1] === '+workbook-info'));
      assert.ok(cliInvocations.some((a) => a[0] === 'sheets' && a[1] === '+table-get' && a.includes('s1')));

      // Verify Mode A CLI Wiki -> Bitable fallback via `wiki +node-get` + `base +record-list`
      const cliWikiBase = await handle.pluginRegistry.fetchFeishuDoc({
        docUrl: 'https://acme.feishu.cn/wiki/WikCliBase1234567890?table=tblShotCli01',
        mode: 'lark-cli',
      });
      assert.equal(cliWikiBase.docType, 'base');
      assert.equal(cliWikiBase.shotsPreviewCount, 2);
      assert.equal(cliWikiBase.tablePreview?.tableId, 'tblShotCli01');
      assert.ok(cliInvocations.some((a) => a[0] === 'wiki' && a[1] === '+node-get'));
      assert.ok(cliInvocations.some((a) => a[0] === 'base' && a[1] === '+record-list'));

      // Verify missing_scope causes checkFeishuReadiness to treat CLI as not ready (preferring OpenAPI when configured)
      const missingScopeReadiness = await checkLarkCliStatus({
        findLarkCli: async () => '/usr/local/bin/lark-cli',
        execFile: async (_bin, args) => {
          if (args[0] === '--version') return { stdout: '1.0.101', stderr: '' };
          return {
            stdout: JSON.stringify({
              identities: { user: { available: true, status: 'ready', tokenStatus: 'valid', scope: 'im:message' } },
            }),
            stderr: '',
          };
        },
        env: {},
      });
      assert.equal(missingScopeReadiness.setupState, 'missing_scope');
      const noCredsRegistry = new PluginRegistry({
        store: handle.store,
        providers: new ProviderService(path.join(tmpRoot, 'missing-scope-config.json')),
        feishuDeps: {
          findLarkCli: async () => '/usr/local/bin/lark-cli',
          execFile: async (_bin, args) => {
            if (args[0] === '--version') return { stdout: '1.0.101', stderr: '' };
            return {
              stdout: JSON.stringify({
                identities: { user: { available: true, status: 'ready', tokenStatus: 'valid', scope: 'im:message' } },
              }),
              stderr: '',
            };
          },
          env: {},
        },
      });
      const readinessMissing = await noCredsRegistry.checkFeishuStatus();
      assert.equal(readinessMissing.ok, false);
      assert.equal(readinessMissing.recommendedMode, 'none');

      // Verify OpenAPI Wiki -> Bitable + OpenAPI Sheets bounded range & tab auto-selection
      const wikiBase = await handle.pluginRegistry.fetchFeishuDoc({
        docUrl: 'https://acme.feishu.cn/wiki/WikBitableNode123456',
        mode: 'openapi',
      });
      assert.equal(wikiBase.docType, 'base');
      assert.equal(wikiBase.shotsPreviewCount, 2);
      assert.equal(wikiBase.tablePreview?.tableId, 'tblMain01');

      const openApiSheet = await handle.pluginRegistry.fetchFeishuDoc({
        docUrl: 'https://acme.feishu.cn/sheets/ShtOpenApi12345678',
        mode: 'openapi',
      });
      assert.equal(openApiSheet.docType, 'sheets');
      assert.equal(openApiSheet.shotsPreviewCount, 2);
      assert.equal(openApiSheet.title, '短剧电子表格 · 分镜Sheet');
      assert.equal(openApiSheet.tablePreview?.truncated, true);
      assert.ok(
        openApiSheetValuePaths.some((p) => p.includes('/values/sh01!A1:J140')),
        `Expected bounded A1 range request, got: ${openApiSheetValuePaths.join(', ')}`,
      );

      // 4. P0 Native Agent tools: plan mode allows read-only status/fetch and blocks import; canvas-only & auto allow import!
      const nativeToolNames = new Set(NATIVE_AGENT_TOOLS.map((t) => t.function.name));
      for (const toolName of ['feishu_check_status', 'feishu_fetch_doc', 'feishu_import_to_canvas']) {
        assert.ok(nativeToolNames.has(toolName), `Expected native agent tool ${toolName}`);
      }

      const { project, canvas } = await handle.store.createProject({ name: 'Agent Feishu Target' });
      const planSession = await handle.agentRuntime.createSession(project.id, {
        canvasId: canvas.id,
        mode: 'plan',
      });

      const statusRes = (await handle.agentRuntime.executeNativeTool(
        planSession,
        'feishu_check_status',
        {},
      )) as { ok: boolean; larkCli: { setupState?: string } };
      assert.equal(statusRes.ok, true);
      assert.equal(statusRes.larkCli.setupState, 'ready');

      const fetchRes = (await handle.agentRuntime.executeNativeTool(
        planSession,
        'feishu_fetch_doc',
        { docUrl: 'https://acme.feishu.cn/sheets/ShtCliDemo12345678' },
      )) as { ok: boolean; docType: string; shotsPreviewCount: number };
      assert.equal(fetchRes.ok, true);
      assert.equal(fetchRes.docType, 'sheets');
      assert.equal(fetchRes.shotsPreviewCount, 2);

      const blockedImport = (await handle.agentRuntime.executeNativeTool(
        planSession,
        'feishu_import_to_canvas',
        { docUrl: 'https://acme.feishu.cn/sheets/ShtCliDemo12345678' },
      )) as { error?: string };
      assert.match(blockedImport.error ?? '', /plan/i);

      // Verify canvas-only mode allows feishu_import_to_canvas while still blocking run_node
      const canvasOnlySession = await handle.agentRuntime.createSession(project.id, {
        canvasId: canvas.id,
        mode: 'canvas-only',
      });
      const importRes = (await handle.agentRuntime.executeNativeTool(
        canvasOnlySession,
        'feishu_import_to_canvas',
        {
          docUrl: 'https://acme.feishu.cn/sheets/ShtCliDemo12345678',
          nodeType: 'script',
          extractEntities: false,
        },
      )) as { ok: boolean; canvasId: string; document: { shotCount: number }; node: { id: string } };
      assert.equal(importRes.ok, true);
      assert.equal(importRes.canvasId, canvas.id);
      assert.equal(importRes.document.shotCount, 2);
      const updatedCanvas = await handle.store.getCanvas(project.id, canvas.id);
      assert.ok(updatedCanvas.nodes.some((n) => n.id === importRes.node.id && (n.data.scriptShots?.length ?? 0) === 2));

      // Verify POST /agent/sessions/:sid/messages sanitizes & persists `plugins` on the user message
      const { url } = await handle.listen(0, '127.0.0.1');
      const msgRes = await fetch(
        `${url}/api/projects/${encodeURIComponent(project.id)}/agent/sessions/${encodeURIComponent(canvasOnlySession.id)}/messages`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            content: '测试插件标签持久化',
            agentId: 'nonexistent-local-agent',
            plugins: ['feishu-doc-importer', 'unknown-plugin', 'feishu-doc-importer'],
          }),
        },
      );
      // Fails because agent binary isn't installed, AFTER persisting sanitized user message
      assert.equal(msgRes.status, 500);
      const savedSess = await handle.agentRuntime.getSession(project.id, canvasOnlySession.id);
      const lastUser = savedSess?.messages.find((m) => m.role === 'user');
      assert.deepEqual(lastUser?.plugins, ['feishu-doc-importer']);
    } finally {
      await handle.close();
      await new Promise<void>((resolve) => apiServer.close(() => resolve()));
    }
  });
});
