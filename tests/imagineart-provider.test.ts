import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProviderService } from '../server/providers/store.ts';
import { generateImagineArtMedia, listImagineArtModels } from '../server/providers/imagineart.ts';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('ImagineArt provider', () => {
  it('lists image and video models from the catalog', async () => {
    const seen: string[] = [];
    globalThis.fetch = (async (url: any, init: any) => {
      seen.push(String(url));
      assert.equal(init.headers.Authorization, 'Bearer test-key');
      return jsonResponse({
        status: 'success',
        data: [
          { id: 'imagineart-2.0', type: 'image', inputs: [{ name: 'prompt', required: true }, { name: 'aspect_ratio' }] },
          { id: 'imagineart-frame-1.0', type: 'video', inputs: [{ name: 'image_url', required: true }, { name: 'audio_url', required: true }, { name: 'resolution', required: true }, { name: 'prompt' }] },
          { id: 'some-audio', type: 'audio', inputs: [] },
        ],
        pagination: { has_more: false, next_cursor: null },
      });
    }) as typeof fetch;
    const models = await listImagineArtModels({ apiKey: 'test-key', forceRefresh: true });
    assert.deepEqual(models.map((m) => [m.id, m.modality, m.providerKind]), [
      ['imagineart:imagineart-2.0', 'image', 'imagineart'],
      ['imagineart:imagineart-frame-1.0', 'video', 'imagineart'],
    ]);
    assert.match(seen[0], /^https:\/\/api\.imagine\.art\/v1\/models\?limit=100$/);
  });

  it('submits an image generation, filters unknown inputs, and polls to completion', async () => {
    const calls: Array<{ url: string; body?: any }> = [];
    globalThis.fetch = (async (url: any, init: any) => {
      const body = init?.body ? JSON.parse(init.body) : undefined;
      calls.push({ url: String(url), body });
      if (String(url).endsWith('/models?limit=100')) {
        return jsonResponse({ data: [{ id: 'imagineart-2.0', type: 'image', inputs: [{ name: 'prompt', required: true }, { name: 'aspect_ratio' }] }], pagination: { has_more: false } });
      }
      if (String(url).endsWith('/image/generate')) {
        return jsonResponse({ status: 'success', data: { id: 'gen-1', status: 'pending' } }, 202);
      }
      return jsonResponse({ status: 'success', data: { id: 'gen-1', status: 'completed', images: [{ url: 'https://cdn.example/a.png' }] } });
    }) as typeof fetch;
    await listImagineArtModels({ apiKey: 'test-key', forceRefresh: true });
    const result = await generateImagineArtMedia({
      apiKey: 'test-key', model: 'imagineart:imagineart-2.0', modality: 'image',
      prompt: 'a cat', extraParams: { aspect_ratio: '16:9', bogus: true }, pollMs: 1,
    });
    assert.deepEqual(result, { urls: ['https://cdn.example/a.png'], predictionId: 'gen-1' });
    const submit = calls.find((c) => c.url.endsWith('/image/generate'));
    assert.deepEqual(submit?.body, { model: 'imagineart-2.0', input: { prompt: 'a cat', aspect_ratio: '16:9' } });
  });

  it('keeps the reference image when no catalog schema is cached', async () => {
    const calls: Array<{ url: string; body?: any }> = [];
    globalThis.fetch = (async (url: any, init: any) => {
      const body = init?.body ? JSON.parse(init.body) : undefined;
      calls.push({ url: String(url), body });
      if (String(url).endsWith('/image/generate')) {
        return jsonResponse({ status: 'success', data: { id: 'gen-2', status: 'pending' } }, 202);
      }
      return jsonResponse({ status: 'success', data: { id: 'gen-2', status: 'completed', images: [{ url: 'https://cdn.example/b.png' }] } });
    }) as typeof fetch;
    const result = await generateImagineArtMedia({
      apiKey: 'test-key', model: 'imagineart:partner-edit-1', modality: 'image',
      prompt: 'make it blue', image: 'https://cdn.example/ref.png', pollMs: 1,
    });
    assert.deepEqual(result.urls, ['https://cdn.example/b.png']);
    const submit = calls.find((c) => c.url.endsWith('/image/generate'));
    assert.deepEqual(submit?.body, {
      model: 'partner-edit-1',
      input: { prompt: 'make it blue', image_url: 'https://cdn.example/ref.png' },
    });
  });

  it('names missing required inputs for the avatar video model', async () => {
    globalThis.fetch = (async () => jsonResponse({
      data: [{ id: 'imagineart-frame-1.0', type: 'video', inputs: [{ name: 'image_url', required: true }, { name: 'audio_url', required: true }, { name: 'resolution', required: true }, { name: 'prompt' }] }],
      pagination: { has_more: false },
    })) as typeof fetch;
    await listImagineArtModels({ apiKey: 'test-key', forceRefresh: true });
    await assert.rejects(
      generateImagineArtMedia({ apiKey: 'test-key', model: 'imagineart-frame-1.0', modality: 'video', prompt: 'hi', pollMs: 1 }),
      /requires input\(s\): image_url, audio_url, resolution/,
    );
  });

  it('caches the catalog, honors forceRefresh and preview, and never returns a partial page', async () => {
    let calls = 0;
    const fetcher = (async (url: any) => {
      calls += 1;
      if (String(url).includes('cursor=next')) return jsonResponse({ message: 'boom' }, 500);
      return jsonResponse({
        data: [{ id: 'imagineart-2.0', type: 'image', inputs: [{ name: 'prompt', required: true }] }],
        pagination: { has_more: true, next_cursor: 'next' },
      });
    }) as typeof fetch;
    // Page 2 fails: no partial catalog, and nothing cached from it.
    assert.deepEqual(await listImagineArtModels({ apiKey: 'cache-key', fetcher }), []);
    assert.equal(calls, 2);

    const ok = (async () => {
      calls += 1;
      return jsonResponse({
        data: [{ id: 'imagineart-2.0', type: 'image', inputs: [{ name: 'prompt', required: true }] }],
        pagination: { has_more: false },
      });
    }) as typeof fetch;
    assert.equal((await listImagineArtModels({ apiKey: 'cache-key', fetcher: ok })).length, 1);
    const afterFirst = calls;
    assert.equal((await listImagineArtModels({ apiKey: 'cache-key', fetcher: ok })).length, 1);
    assert.equal(calls, afterFirst); // TTL cache hit
    await listImagineArtModels({ apiKey: 'cache-key', fetcher: ok, forceRefresh: true });
    assert.equal(calls, afterFirst + 1);
    await listImagineArtModels({ apiKey: 'cache-key', fetcher: ok, preview: true });
    assert.equal(calls, afterFirst + 2);
  });

  it('forwards canvas parameters in catalog form and maps edit models to image_urls', async () => {
    const calls: Array<{ url: string; body?: any }> = [];
    const fetcher = (async (url: any, init: any) => {
      const body = init?.body ? JSON.parse(init.body) : undefined;
      calls.push({ url: String(url), body });
      if (String(url).endsWith('/models?limit=100')) {
        return jsonResponse({
          data: [
            { id: 'edit-1', type: 'image', inputs: [
              { name: 'prompt', required: true },
              { name: 'image_urls', kind: 'url_list', required: true },
              { name: 'aspect_ratio', kind: 'enum', values: ['16:9', '9:16'] },
              { name: 'resolution', kind: 'enum', values: ['1K', '2K'] },
            ] },
            { id: 'vid-1', type: 'video', inputs: [
              { name: 'prompt', required: true },
              { name: 'image_url', kind: 'url' },
              { name: 'end_image_url', kind: 'url' },
              { name: 'duration', kind: 'enum', values: ['5', '10'] },
              { name: 'resolution', kind: 'enum', values: ['720P', '1080P'] },
              { name: 'generate_audio', kind: 'bool' },
            ] },
          ],
          pagination: { has_more: false },
        });
      }
      if (String(url).includes('/generate')) {
        return jsonResponse({ data: { id: 'gen-3', status: 'pending' } }, 202);
      }
      return jsonResponse({ data: { id: 'gen-3', status: 'completed', images: [{ url: 'https://cdn.example/c.png' }], videos: [{ url: 'https://cdn.example/c.mp4' }] } });
    }) as typeof fetch;
    await listImagineArtModels({ apiKey: 'canvas-key', fetcher, forceRefresh: true });
    await generateImagineArtMedia({
      apiKey: 'canvas-key', model: 'edit-1', modality: 'image', prompt: 'edit',
      image: 'https://cdn.example/ref.png', aspectRatio: '16:9', resolution: '2k', pollMs: 1, fetcher,
    });
    await generateImagineArtMedia({
      apiKey: 'canvas-key', model: 'vid-1', modality: 'video', prompt: 'move',
      image: 'https://cdn.example/first.png', lastImage: 'https://cdn.example/last.png',
      duration: 5, resolution: '720p', generateAudio: true, pollMs: 1, fetcher,
    });
    const submits = calls.filter((c) => c.url.includes('/generate'));
    assert.deepEqual(submits[0].body.input, {
      prompt: 'edit', aspect_ratio: '16:9', resolution: '2K',
      image_urls: ['https://cdn.example/ref.png'],
    });
    assert.deepEqual(submits[1].body.input, {
      prompt: 'move', resolution: '720P', duration: '5', generate_audio: true,
      image_url: 'https://cdn.example/first.png', end_image_url: 'https://cdn.example/last.png',
    });
  });

  it('rejects local reference media instead of silently dropping it', async () => {
    for (const image of ['/tmp/ref.png', 'data:image/png;base64,AAAA', Buffer.from('x')]) {
      await assert.rejects(
        generateImagineArtMedia({ apiKey: 'k', model: 'imagineart-2.0-edit', modality: 'image', prompt: 'x', image }),
        /Local files and data: URIs are not supported/,
      );
    }
  });

  it('treats cancelled and expired as terminal and truncates upstream errors', async () => {
    for (const status of ['cancelled', 'canceled', 'error', 'expired']) {
      const fetcher = (async (url: any) => String(url).includes('/generate')
        ? jsonResponse({ data: { id: 'gen-4', status: 'pending' } }, 202)
        : jsonResponse({ data: { id: 'gen-4', status } })) as typeof fetch;
      await assert.rejects(
        generateImagineArtMedia({ apiKey: 'k', model: 'imagineart-2.0', modality: 'image', prompt: 'x', pollMs: 1, fetcher }),
        new RegExp(`generation ${status}`),
      );
    }
    const fetcher = (async () => new Response('x'.repeat(1000), { status: 400 })) as typeof fetch;
    await assert.rejects(
      generateImagineArtMedia({ apiKey: 'k', model: 'imagineart-2.0', modality: 'image', prompt: 'x', fetcher }),
      (error: Error) => error.message.length < 400,
    );
    const pollFetcher = (async (url: any) => String(url).includes('/generate')
      ? jsonResponse({ data: { id: 'gen-5', status: 'pending' } }, 202)
      : new Response('<html>nope</html>', { status: 200 })) as typeof fetch;
    await assert.rejects(
      generateImagineArtMedia({ apiKey: 'k', model: 'imagineart-2.0', modality: 'image', prompt: 'x', pollMs: 1, fetcher: pollFetcher }),
      /non-JSON/,
    );
  });

  it('ProviderService reads an older config without ImagineArt and rejects text/audio up front', async () => {
    const root = await mkdtemp(join(tmpdir(), 'opentv-imagineart-'));
    const previousKey = process.env.IMAGINE_API_KEY;
    delete process.env.IMAGINE_API_KEY;
    try {
      const configPath = join(root, 'config.json');
      // Config written before ImagineArt existed.
      await writeFile(configPath, JSON.stringify({ providers: [
        { id: 'fal', kind: 'fal', name: 'fal.ai', enabled: true, baseUrl: 'https://queue.fal.run' },
      ] }));
      const service = new ProviderService(configPath, null as any);
      const providers = await service.listProviders();
      const imagine = providers.find((p) => p.id === 'imagineart');
      assert.ok(imagine, 'default ImagineArt provider appears for older configs');
      assert.equal(imagine.enabled, false);
      assert.equal(imagine.defaultVideoModel, undefined);
      // Text/audio are rejected by preflight, before any dispatch hook runs.
      let dispatched = false;
      const beforeDispatch = async () => { dispatched = true; };
      await assert.rejects(
        service.generateAudio({ model: 'imagineart:imagineart-2.0', providerId: 'imagineart', prompt: 'hi', beforeDispatch }),
        /does not support audio|API key is missing|unavailable/i,
      );
      assert.equal(dispatched, false);
    } finally {
      if (previousKey === undefined) delete process.env.IMAGINE_API_KEY;
      else process.env.IMAGINE_API_KEY = previousKey;
      await rm(root, { recursive: true, force: true });
    }
  });
});
