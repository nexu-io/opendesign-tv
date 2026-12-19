import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getAllowedAspectRatios } from '../shared/model-capabilities.ts';
import { generateCompatibleImage, listCompatibleModels } from '../server/providers/compatible.ts';

test('GPT Image 2.6 sends a size for fixed canvas ratios on compatible endpoints', async t => {
  const baseUrl = 'https://images.example.invalid/v1';
  const requests: Array<{ model: string; size?: string }> = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(url, baseUrl + '/images/generations');
    requests.push(JSON.parse(String(options.body)));
    return Response.json({ data: [{ b64_json: 'cG5n' }] });
  });

  const cases = [
    { model: 'gpt-image-2.6', aspectRatio: '9:16', resolution: '1K', size: '720x1280' },
    { model: 'gpt-image-2.6', aspectRatio: '16:9', resolution: '1K', size: '1280x720' },
    { model: 'gpt-image-2.6', aspectRatio: '1:1', resolution: '1K', size: '1024x1024' },
    { model: 'gpt-image-2.6', aspectRatio: '16:9', resolution: '2K', size: '2816x1584' },
    { model: 'gpt-image-2.6', aspectRatio: 'auto', resolution: '1K' },
    { model: 'gpt-image-1', aspectRatio: '9:16', resolution: '1K' },
  ];
  for (const { size, ...request } of cases) {
    await generateCompatibleImage({ ...request, baseUrl, providerId: 'offline', prompt: 'portrait' });
    assert.equal(requests.at(-1)?.size, size);
  }
  assert.equal(requests.length, cases.length);
});

test('fixed image options and outgoing dimensions agree across GPT Image and Seedream tiers', async t => {
  const baseUrl = 'https://images.example.invalid/v1';
  const gptModels = ['gpt-image-2.6', 'gpt-image-2.5-sunburst', 'gpt-image-1'];
  const arkModels = ['doubao-seedream-5-0-flash-260915', 'doubao-seedream-3-0-t2i-250415'];
  const fixedRatios = ['1:1', '16:9', '9:16', '3:4', '4:3', '3:2', '2:3', '5:4', '4:5', '2:1', '1:2', '21:9', '9:21'];
  let size: string | undefined;
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    if (url.endsWith('/models')) return Response.json({ data: [...gptModels, ...arkModels].map(id => ({ id })) });
    size = JSON.parse(String(options.body)).size;
    return Response.json({ data: [{ b64_json: 'cG5n' }] });
  });
  const compatible = { baseUrl, providerId: 'wide-compatible' };
  const ark = { baseUrl, providerId: 'volcengine-ark' };
  const catalog = await listCompatibleModels(compatible);
  const arkCatalog = await listCompatibleModels(ark);
  for (const id of gptModels.slice(0, 2)) {
    const model = catalog.find(m => m.id === id);
    assert.deepEqual(new Set(getAllowedAspectRatios('image', model)), new Set(['auto', ...fixedRatios]));
    for (const resolution of ['1K', '2K', '4K']) {
      for (const ratio of fixedRatios) {
        await generateCompatibleImage({ ...compatible, model: id, aspectRatio: ratio, resolution, prompt: 'test' });
        const [width, height] = (size ?? '').split('x').map(Number);
        const [rW, rH] = ratio.split(':').map(Number);
        assert.equal(width * rH, height * rW, `${id} ${ratio} ${resolution}`);
        assert.equal(width % 16, 0);
        assert.equal(height % 16, 0);
        assert.ok(Math.max(width, height) <= 3840);
        assert.ok(width * height >= 655_360 && width * height <= 8_294_400);
      }
    }
  }

  assert.deepEqual(getAllowedAspectRatios('image', catalog.find(m => m.id === gptModels[2])), ['auto', '9:16', '16:9', '1:1']);
  assert.ok(!getAllowedAspectRatios('image', arkCatalog.find(m => m.id === arkModels[1])).includes('9:21'));
  assert.deepEqual(new Set(getAllowedAspectRatios('image', arkCatalog.find(m => m.id === arkModels[0]))), new Set(['auto', ...fixedRatios]));
  await generateCompatibleImage({ ...ark, model: arkModels[0], aspectRatio: '9:21', resolution: '2K', prompt: 'test' });
  assert.equal(size, '1338x3122');
});
