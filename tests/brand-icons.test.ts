import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  BRAND_ICON_SPECS,
  resolveAgentBrandId,
  resolveMcpClientBrandId,
  resolveModelBrandId,
  resolveProviderBrandId,
} from '../shared/brand-icons.ts';
import { BUILTIN_LOCAL_AGENTS } from '../server/agents/discovery.ts';

const BRANDS_DIR = path.resolve(import.meta.dirname, '../web/src/assets/brands');

function assertBrandFileExists(brandId: string | undefined, label: string) {
  assert.ok(brandId, `${label}: expected a resolved brand ID`);
  const spec = BRAND_ICON_SPECS[brandId];
  assert.ok(spec, `${label}: expected BRAND_ICON_SPECS entry for "${brandId}"`);
  if (spec.file) {
    const abs = path.join(BRANDS_DIR, spec.file);
    assert.ok(fs.existsSync(abs), `${label}: missing SVG file ${abs}`);
  }
  if (spec.markFile) {
    const absMark = path.join(BRANDS_DIR, spec.markFile);
    assert.ok(fs.existsSync(absMark), `${label}: missing mark SVG file ${absMark}`);
  }
}

test('every built-in model provider resolves to a valid brand icon asset', () => {
  const builtinProviders: Array<{ id: string; kind: string }> = [
    { id: 'opendesign-account', kind: 'opendesign-account' },
    { id: 'atlascloud', kind: 'atlascloud' },
    { id: 'fal', kind: 'fal' },
    { id: 'wavespeed', kind: 'wavespeed' },
    { id: 'aiboom', kind: 'aiboom' },
    { id: 'openrouter', kind: 'openai-compatible' },
    { id: 'new-api', kind: 'openai-compatible' },
    { id: 'openai', kind: 'openai-compatible' },
    { id: 'gemini', kind: 'openai-compatible' },
    { id: 'deepseek', kind: 'openai-compatible' },
    { id: 'comfyui', kind: 'openai-compatible' },
    { id: 'local-minimax-h3', kind: 'local-video' },
  ];

  for (const p of builtinProviders) {
    assertBrandFileExists(resolveProviderBrandId(p), `provider:${p.id}`);
  }

  // Custom provider without matching ID falls back cleanly by kind or undefined (never crashes)
  assert.equal(resolveProviderBrandId({ id: 'my-relay', kind: 'openai-compatible' }), undefined);
  assert.equal(resolveProviderBrandId({ id: 'my-fal', kind: 'fal' }), 'fal');
});

test('every built-in local agent resolves to a valid brand spec and SVG', () => {
  assertBrandFileExists(resolveAgentBrandId('opentv-native'), 'agent:opentv-native');

  for (const agent of BUILTIN_LOCAL_AGENTS) {
    const brandId = resolveAgentBrandId({ id: agent.id, icon: agent.icon });
    assertBrandFileExists(brandId, `agent:${agent.id}`);
  }

  assert.equal(resolveAgentBrandId({ id: 'custom-dir', icon: 'codex', isCustom: true }), undefined);
});

test('every MCP host client resolves to a valid brand spec and SVG', () => {
  const mcpClients: Array<{ id: string; hostId: string }> = [
    { id: 'claude-code', hostId: 'claude' },
    { id: 'codex', hostId: 'codex' },
    { id: 'antigravity', hostId: 'agy' },
    { id: 'cursor', hostId: 'cursor' },
    { id: 'claude-desktop', hostId: 'claude-desktop' },
    { id: 'vscode', hostId: 'vscode' },
    { id: 'dsh', hostId: 'dsh' },
    { id: 'opencode', hostId: 'opencode' },
    { id: 'workbuddy', hostId: 'workbuddy' },
    { id: 'chatgpt', hostId: 'chatgpt' },
  ];

  for (const client of mcpClients) {
    assertBrandFileExists(
      resolveMcpClientBrandId(client.id, client.hostId),
      `mcp:${client.id}`,
    );
  }

  assert.equal(resolveMcpClientBrandId('generic-mcp', 'generic'), undefined);
});

test('multimodal and text model IDs resolve to expected vendor brand marks', () => {
  const cases: Array<[string, string]> = [
    ['opendesign:byteplus-tts-2', 'bytedance'],
    ['opendesign:doubao-seedance-2-5-260628', 'bytedance'],
    ['opendesign:doubao-seedance-2-5-flash-261115', 'bytedance'],
    ['opendesign:elevenlabs-music-v2', 'elevenlabs'],
    ['opendesign:elevenlabs-sfx-v3', 'elevenlabs'],
    ['opendesign:elevenlabs-v3', 'elevenlabs'],
    ['opendesign:gpt-image-2', 'openai'],
    ['opendesign:gpt-image-2-6-flare', 'openai'],
    ['google/nano-banana-pro', 'nano-banana'],
    ['fal-ai/flux/dev', 'flux'],
    ['happywan-2.1', 'happywan'],
    ['alibaba/wan-2.6', 'alibaba'],
    ['sand-ai/magi-2', 'sandai'],
    ['suno-v4', 'suno'],
    ['gemini-4-neon', 'gemini'],
    ['claude-sonnet-5-5', 'claude-code'],
    ['deepseek-ai/deepseek-v4.1-flash', 'deepseek'],
    ['minimax-h3', 'minimax'],
  ];

  for (const [modelId, expected] of cases) {
    const resolved = resolveModelBrandId(modelId);
    assert.equal(resolved, expected, `model:${modelId}`);
    assertBrandFileExists(resolved, `model:${modelId}`);
  }
});
