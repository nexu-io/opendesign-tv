import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import type { LocalH3DoctorReport, ProviderConfig } from '../shared/types.ts';
import {
  detectLocalVideoEngine,
  generateLocalImage,
  generateLocalVideo,
  isSdcppEndpointUrl,
  listLocalVideoModels,
  resolveTelaUpscalerSpec,
  testLocalVideoConnection,
} from '../server/providers/local-video.ts';
import { createServer } from './fixtures/server.ts';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const SYNTHETIC_MP4 = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
  0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
  0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31,
]);

const SYNTHETIC_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

describe('Local stable-diffusion.cpp (GGUF) & RelayVSR/SeedVR2 Upscaler Suite', () => {
  const tempDirs: string[] = [];
  const servers: http.Server[] = [];

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  async function startMockServer(
    handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
  ): Promise<{ server: http.Server; baseUrl: string }> {
    const server = http.createServer(handler);
    servers.push(server);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
  }

  after(async () => {
    for (const s of servers) {
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
    for (const dir of tempDirs) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('auto-detects, connects, and runs GGUF image, upscale & video jobs via stable-diffusion.cpp sd-server', async () => {
    assert.equal(isSdcppEndpointUrl('http://127.0.0.1:1234'), true);
    assert.equal(isSdcppEndpointUrl('http://192.168.1.50:9000/sdcpp/v1'), true);
    assert.equal(isSdcppEndpointUrl('http://127.0.0.1:8765'), false);
    assert.equal(detectLocalVideoEngine({ baseUrl: 'http://127.0.0.1:1234' }), 'sdcpp');
    assert.equal(detectLocalVideoEngine({ baseUrl: 'http://192.168.1.50:7860', notes: 'engine=sdcpp' }), 'sdcpp');

    const sdModels = listLocalVideoModels({
      id: 'local-minimax-h3',
      kind: 'local-video',
      name: 'sd.cpp',
      enabled: true,
      baseUrl: 'http://127.0.0.1:1234',
      notes: 'engine=sdcpp',
    });
    assert.ok(sdModels.some((m) => m.id === 'local/minimax-h3-image' && m.name.includes('Ideogram 4.6')));
    assert.ok(sdModels.some((m) => m.id === 'local/sdcpp-image-upscaler' && m.supportedModes?.includes('upscale')));

    const API_KEY = 'sdcpp-key';
    const captured: {
      lastImgPayload: Record<string, unknown> | null;
      lastVidPayload: Record<string, unknown> | null;
      cancelledJobs: string[];
    } = { lastImgPayload: null, lastVidPayload: null, cancelledJobs: [] };
    const polls = new Map<string, number>();

    const { baseUrl } = await startMockServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (req.headers.authorization !== `Bearer ${API_KEY}`) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/sdcpp/v1/capabilities') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          model: { name: 'ideogram_4.6_dev_Q4_K_M.gguf', architecture: 'ideogram4' },
          runtime: { recipe: 'ideogram-4.6-dev', status: 'configured' },
          generation_features: { ref_images: true },
        }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/sdcpp/v1/models/status') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'configured', recipe: 'ideogram-4.6-dev' }));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/sdcpp/v1/img_gen') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          captured.lastImgPayload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
          polls.set('job_img_1', 0);
          res.writeHead(202, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ id: 'job_img_1', kind: 'img_gen', status: 'queued', poll_url: '/sdcpp/v1/jobs/job_img_1' }));
        });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/sdcpp/v1/vid_gen') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          captured.lastVidPayload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
          polls.set('job_vid_1', 0);
          res.writeHead(202, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ id: 'job_vid_1', kind: 'vid_gen', status: 'queued', poll_url: '/sdcpp/v1/jobs/job_vid_1' }));
        });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/sdcpp/v1/jobs/job_img_1') {
        const n = (polls.get('job_img_1') ?? 0) + 1;
        polls.set('job_img_1', n);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (n === 1) {
          res.end(JSON.stringify({
            id: 'job_img_1',
            status: 'generating',
            progress: { stage: 'sampling', completed: 6, total: 12, unit: 'steps' },
          }));
        } else {
          res.end(JSON.stringify({
            id: 'job_img_1',
            status: 'completed',
            result: { output_format: 'png', images: [{ index: 0, b64_json: SYNTHETIC_PNG.toString('base64') }] },
          }));
        }
        return;
      }

      if (req.method === 'GET' && url.pathname === '/sdcpp/v1/jobs/job_vid_1') {
        const n = (polls.get('job_vid_1') ?? 0) + 1;
        polls.set('job_vid_1', n);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (n === 1) {
          res.end(JSON.stringify({
            id: 'job_vid_1',
            status: 'generating',
            progress: { stage: 'sampling', detail: 'high_noise', completed: 4, total: 8, unit: 'steps' },
          }));
        } else {
          res.end(JSON.stringify({
            id: 'job_vid_1',
            status: 'completed',
            result: { output_format: 'mp4', mime_type: 'video/mp4', b64_json: SYNTHETIC_MP4.toString('base64') },
          }));
        }
        return;
      }

      if (req.method === 'POST' && url.pathname.endsWith('/cancel')) {
        const parts = url.pathname.split('/');
        captured.cancelledJobs.push(parts[parts.length - 2] || '');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'cancelled' }));
        return;
      }

      res.writeHead(404);
      res.end();
    });

    // Connection tests
    const unauth = await testLocalVideoConnection({
      id: 'local-minimax-h3', kind: 'local-video', name: 'sd.cpp', enabled: true, baseUrl, notes: 'engine=sdcpp',
    });
    assert.equal(unauth.ok, false);
    assert.match(unauth.message, /API key/i);

    const auth = await testLocalVideoConnection({
      id: 'local-minimax-h3', kind: 'local-video', name: 'sd.cpp', enabled: true, baseUrl, apiKey: API_KEY, notes: 'engine=sdcpp',
    });
    assert.equal(auth.ok, true);
    assert.match(auth.message, /ideogram-4\.6-dev/);

    // Multi-ref image edit via /sdcpp/v1/img_gen
    const imgProgress: string[] = [];
    const imgRes = await generateLocalImage({
      baseUrl,
      apiKey: API_KEY,
      notes: 'engine=sdcpp',
      model: 'local/minimax-h3-image',
      prompt: 'Character turnaround sheet of <image:1>',
      referenceImages: [SYNTHETIC_PNG],
      aspectRatio: '1:1',
      resolution: '720p',
      onProgress: (m) => { imgProgress.push(m); },
    });
    assert.deepEqual(imgRes.outputs[0].buffer, SYNTHETIC_PNG);
    assert.equal(Array.isArray(captured.lastImgPayload?.ref_images) ? captured.lastImgPayload.ref_images.length : 0, 1);
    assert.ok(imgProgress.some((line) => line.includes('6/12')));

    // Hires image upscale via /sdcpp/v1/img_gen
    const upRes = await generateLocalImage({
      baseUrl,
      apiKey: API_KEY,
      notes: 'engine=sdcpp',
      model: 'local/sdcpp-image-upscaler',
      mode: 'upscale',
      outscale: 2,
      prompt: '',
      referenceImages: [SYNTHETIC_PNG],
      aspectRatio: '1:1',
      resolution: '720p',
    });
    assert.deepEqual(upRes.outputs[0].buffer, SYNTHETIC_PNG);
    assert.equal((captured.lastImgPayload?.hires as { enabled?: boolean; scale?: number })?.enabled, true);
    assert.equal((captured.lastImgPayload?.hires as { enabled?: boolean; scale?: number })?.scale, 2);

    // GGUF Ref2VA video generation via /sdcpp/v1/vid_gen
    const vidProgress: string[] = [];
    const vidRes = await generateLocalVideo({
      baseUrl,
      apiKey: API_KEY,
      notes: 'engine=sdcpp',
      model: 'local/minimax-h3-ref2va',
      prompt: 'Neon rain street scene with <Picture 1>',
      referenceImages: [SYNTHETIC_PNG, SYNTHETIC_PNG],
      duration: 4,
      aspectRatio: '16:9',
      resolution: '480p',
      onProgress: (m) => { vidProgress.push(m); },
    });
    assert.deepEqual(vidRes.outputs[0].buffer, SYNTHETIC_MP4);
    assert.equal(captured.lastVidPayload?.init_image, undefined);
    assert.equal(Array.isArray(captured.lastVidPayload?.ref_images) ? captured.lastVidPayload.ref_images.length : 0, 2);
    assert.ok(vidProgress.some((line) => line.includes('high_noise')));

    // register-h3.mjs --engine sdcpp + /api/local-h3/connect verification
    const regDir = await makeTempDir('h3-sdcpp-');
    const cfgPath = path.join(regDir, 'config.json');
    await execFileAsync(process.execPath, [
      path.join(REPO_ROOT, 'scripts/local-h3/register-h3.mjs'),
      '--engine', 'sdcpp',
      '--base-url', baseUrl,
      '--api-key', API_KEY,
      '--config', cfgPath,
      '--json',
    ]);
    const savedCfg = JSON.parse(await readFile(cfgPath, 'utf8')) as { providers: ProviderConfig[] };
    const savedLocal = savedCfg.providers.find((p) => p.id === 'local-minimax-h3');
    assert.equal(savedLocal?.notes, 'engine=sdcpp');

    const srv = await createServer();
    try {
      const connectRes = await srv.app.request('/api/local-h3/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ engine: 'sdcpp', baseUrl, apiKey: API_KEY, verify: true }),
      });
      assert.equal(connectRes.status, 200);
    } finally {
      await srv.close();
    }

    // doctor-h3.mjs auto-detects sd-server on :1234 without false-positives on non-sdcpp :1234
    const preload = path.join(regDir, 'sdcpp-doctor.mjs');
    await writeFile(
      preload,
      `
        import os from 'node:os';
        import child from 'node:child_process';
        import { syncBuiltinESMExports } from 'node:module';
        os.platform = () => 'linux';
        os.arch = () => 'x64';
        os.totalmem = () => 32 * 1024 ** 3;
        child.execFileSync = (cmd) => cmd === 'nvidia-smi' ? 'NVIDIA GeForce RTX 4090, 24576, 8.9\\n' : '';
        syncBuiltinESMExports();
        globalThis.fetch = async (url) => {
          const u = String(url);
          if (u === 'http://127.0.0.1:1234/sdcpp/v1/capabilities') {
            return { ok: true, status: 200, json: async () => ({ runtime: { recipe: 'ltx-2.5-gguf' }, model: { name: 'ltx-2.5.gguf' } }) };
          }
          if (u === 'http://127.0.0.1:1234/sdcpp/v1/models/status') {
            return { ok: true, status: 200, json: async () => ({ status: 'configured', recipe: 'ltx-2.5-gguf' }) };
          }
          return { ok: false, status: 0, json: async () => null };
        };
      `,
    );
    const { stdout } = await execFileAsync(
      process.execPath,
      ['--import', pathToFileURL(preload).href, path.join(REPO_ROOT, 'scripts/local-h3/doctor-h3.mjs'), '--json', '--install-dir', regDir],
    );
    const docReport = JSON.parse(stdout) as LocalH3DoctorReport;
    assert.equal(docReport.recommendedEngine, 'sdcpp');
    assert.equal(docReport.recommendationCode, 'nvidia_sdcpp_running');
    assert.equal(docReport.activeEndpoint, 'http://127.0.0.1:1234');
    assert.match(docReport.services.find((s) => s.engine === 'sdcpp')?.detail || '', /ltx-2\.5-gguf/);
  });

  it('runs standalone RelayVSR & SeedVR2 local video and image upscaling via BYO tela serve', async () => {
    assert.equal(resolveTelaUpscalerSpec('local/relayvsr-video-upscaler', 'upscale', 2), 'relayvsr:x2');
    assert.equal(resolveTelaUpscalerSpec('local/relayvsr-video-upscaler', 'upscale', 4), 'relayvsr:x4');
    assert.equal(resolveTelaUpscalerSpec('local/seedvr2-video-upscaler', 'upscale', 2), 'seedvr2:x2');
    assert.equal(resolveTelaUpscalerSpec('local/seedvr2-7b-video-upscaler', 'upscale', 2), 'seedvr2-7b:x2');
    assert.equal(resolveTelaUpscalerSpec('local/minimax-h3-fl2va', 'text-to-video'), undefined);

    const telaModels = listLocalVideoModels({
      id: 'local-minimax-h3',
      kind: 'local-video',
      name: 'Tela',
      enabled: true,
      baseUrl: 'http://127.0.0.1:8765',
      notes: 'engine=tela',
    });
    assert.ok(telaModels.some((m) => m.id === 'local/relayvsr-video-upscaler' && m.supportedModes?.includes('upscale')));
    assert.ok(telaModels.some((m) => m.id === 'local/seedvr2-video-upscaler' && m.supportedModes?.includes('upscale')));
    assert.ok(telaModels.some((m) => m.id === 'local/relayvsr-image-upscaler' && m.supportedModes?.includes('upscale')));
    assert.ok(telaModels.some((m) => m.id === 'local/seedvr2-image-upscaler' && m.supportedModes?.includes('upscale')));

    const captured: {
      videoPayload: Record<string, unknown> | null;
      imagePayload: Record<string, unknown> | null;
      deletedId: string;
    } = { videoPayload: null, imagePayload: null, deletedId: '' };

    const { baseUrl } = await startMockServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (req.method === 'POST' && url.pathname === '/v1/videos') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          captured.videoPayload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
          res.writeHead(202, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ id: 'vid_up_1', status: 'completed', progress: 100 }));
        });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/v1/videos/vid_up_1/content') {
        res.writeHead(200, { 'Content-Type': 'video/mp4' });
        res.end(SYNTHETIC_MP4);
        return;
      }
      if (req.method === 'DELETE' && url.pathname === '/v1/videos/vid_up_1') {
        captured.deletedId = 'vid_up_1';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ deleted: true }));
        return;
      }
      if (req.method === 'POST' && url.pathname === '/v1/images/edits') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          captured.imagePayload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: [{ b64_json: SYNTHETIC_PNG.toString('base64') }] }));
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const videoUp = await generateLocalVideo({
      baseUrl,
      notes: 'engine=tela',
      model: 'local/relayvsr-video-upscaler',
      mode: 'upscale',
      outscale: 2,
      prompt: '',
      video: SYNTHETIC_MP4,
    });
    assert.deepEqual(videoUp.outputs[0].buffer, SYNTHETIC_MP4);
    assert.equal(captured.videoPayload?.upscaler, 'relayvsr:x2');
    assert.equal(captured.videoPayload?.model, undefined);
    assert.equal(captured.videoPayload?.prompt, undefined);
    assert.equal(Array.isArray(captured.videoPayload?.refs) ? captured.videoPayload.refs.length : 0, 1);
    assert.equal(captured.deletedId, 'vid_up_1');

    const imgUp = await generateLocalImage({
      baseUrl,
      notes: 'engine=tela',
      model: 'local/seedvr2-image-upscaler',
      mode: 'upscale',
      outscale: 2,
      prompt: '',
      referenceImages: [SYNTHETIC_PNG],
    });
    assert.deepEqual(imgUp.outputs[0].buffer, SYNTHETIC_PNG);
    assert.equal(captured.imagePayload?.upscaler, 'seedvr2:x2');
    assert.equal(captured.imagePayload?.model, undefined);
    assert.equal(captured.imagePayload?.prompt, undefined);
    assert.equal(typeof captured.imagePayload?.image, 'string');
  });
});
