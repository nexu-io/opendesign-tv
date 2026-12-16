import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { arkTaskBaseUrl, HARYAI_BASE_URL, isArkVideoModel, isHaryAiProvider, requiresCompatibleKey } from '../shared/compatible-provider.ts';
import { clearCompatibleModelsCache, listCompatibleModels } from '../server/providers/compatible.ts';

// Rows as HaryAI's /v1/models returns them (trimmed to the fields read here).
const CATALOG = [
  { id: 'doubao-seedance-2-5-260628', kind: 'video', api: 'ark', model_type: 'video' },
  { id: 'dreamina-seedance-2-5-260628', kind: 'video', api: 'ark', model_type: 'video' },
  { id: 'kling-4.5-preview', kind: 'video', api: 'ark', model_type: 'video' },
  { id: 'happywan', kind: 'video', api: 'dashscope', model_type: 'video' },
  { id: 'gemini-nano-banana-3', kind: 'image', model_type: 'image' },
  { id: 'dola-seedream-5-5-261028', kind: 'image', model_type: 'image' },
  { id: 'claude-sonnet-5-5', kind: 'chat', model_type: 'text' },
  { id: 'doubao-seed-audio-1-5-261128', kind: 'audio', api: 'ark', model_type: 'audio' },
];

describe('HaryAI provider', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
    clearCompatibleModelsCache('haryai');
  });

  it('drives Seedance, including BytePlus dreamina ids, through Ark tasks under /api/v3', () => {
    assert.equal(isHaryAiProvider('haryai', HARYAI_BASE_URL), true);
    assert.equal(isHaryAiProvider('my-relay', 'https://api.haryai.com/v1'), true);
    assert.equal(isHaryAiProvider('new-api', 'https://api.openai.com/v1'), false);
    assert.equal(isArkVideoModel('haryai', HARYAI_BASE_URL, 'doubao-seedance-2-5-260628'), true);
    assert.equal(isArkVideoModel('haryai', HARYAI_BASE_URL, 'dreamina-seedance-2-5-260628'), true);
    assert.equal(isArkVideoModel('haryai', HARYAI_BASE_URL, 'kling-4.5-preview'), false);
    assert.equal(isArkVideoModel('new-api', 'https://api.openai.com/v1', 'doubao-seedance-2-5-260628'), false);
    assert.equal(arkTaskBaseUrl('haryai', HARYAI_BASE_URL), 'https://api.haryai.com/api/v3');
    const ark = 'https://ark.cn-beijing.volces.com/api/v3';
    assert.equal(arkTaskBaseUrl('volcengine-ark', ark), ark);
  });

  it('needs a key for the preset and for any custom provider on the HaryAI host', () => {
    assert.equal(requiresCompatibleKey('haryai'), true);
    assert.equal(requiresCompatibleKey('my-relay', 'https://api.haryai.com/v1'), true);
    assert.equal(requiresCompatibleKey('my-relay', 'https://example.com/v1'), false);
  });

  it('trusts the catalog kind and skips rows this client cannot drive', async () => {
    const seen: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      seen.push(String(input));
      return new Response(JSON.stringify({ data: CATALOG }), { headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    const models = await listCompatibleModels({ providerId: 'haryai', baseUrl: HARYAI_BASE_URL, apiKey: 'sk-test' });
    assert.deepEqual(seen, ['https://api.haryai.com/v1/models']);
    assert.deepEqual(Object.fromEntries(models.map(m => [m.id, m.modality])), {
      'doubao-seedance-2-5-260628': 'video',
      'dreamina-seedance-2-5-260628': 'video',
      'gemini-nano-banana-3': 'image',
      'dola-seedream-5-5-261028': 'image',
      'claude-sonnet-5-5': 'text',
    });
  });
});
