import { useState } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  LogIn,
  LogOut,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Zap,
} from 'lucide-react';
import { Button } from 'open-design-ui/button';
import { cn } from 'open-design-ui/cn';
import { IconButton } from 'open-design-ui/icon-button';
import { getCostSavingsBadge } from '@shared/model-presets';
import type { ProviderConfig, ProviderKind } from '@shared/types';
import { useAppStore, useI18n } from '../../store/useAppStore';
import { LocalH3Card } from './LocalH3Card';
import { SelectDropdown } from '../common/SelectDropdown';
import { tx } from '@/i18n/runtime';

export function ModelManagerPanel() {
  const t = useI18n();
  const locale = useAppStore((s) => s.locale);
  const providers = useAppStore((s) => s.providers);
  const models = useAppStore((s) => s.models);
  const accountStatus = useAppStore((s) => s.accountStatus);
  const saveProvider = useAppStore((s) => s.saveProvider);
  const deleteProvider = useAppStore((s) => s.deleteProvider);
  const testProvider = useAppStore((s) => s.testProvider);
  const refreshAccount = useAppStore((s) => s.refreshAccount);
  const loginOpenDesign = useAppStore((s) => s.loginOpenDesign);
  const logoutOpenDesign = useAppStore((s) => s.logoutOpenDesign);
  const pushToast = useAppStore((s) => s.pushToast);

  const [tab, setTab] = useState<'agent' | 'generation'>('generation');
  const [modalityFilter, setModalityFilter] = useState<'all' | 'image' | 'video' | 'audio'>('all');
  const [search, setSearch] = useState('');
  const [showAddProvider, setShowAddProvider] = useState(false);

  const [drafts, setDrafts] = useState<Record<string, { apiKey: string; baseUrl: string; enabled: boolean }>>({});
  const [revealedKeys, setRevealedKeys] = useState<Record<string, boolean>>({});
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; message?: string }>>({});

  const [newName, setNewName] = useState('');
  const [newKind, setNewKind] = useState<ProviderKind>('openai-compatible');
  const [newBaseUrl, setNewBaseUrl] = useState('https://api.openai.com/v1');
  const [newApiKey, setNewApiKey] = useState('');

  const getDraft = (p: ProviderConfig) =>
    drafts[p.id] ?? {
      apiKey: p.apiKey ?? '',
      baseUrl: p.baseUrl ?? '',
      enabled: p.enabled,
    };

  const setDraft = (p: ProviderConfig, patch: Partial<{ apiKey: string; baseUrl: string; enabled: boolean }>) => {
    const cur = getDraft(p);
    setDrafts((prev) => ({ ...prev, [p.id]: { ...cur, ...patch } }));
  };

  const handleSaveProvider = async (p: ProviderConfig) => {
    const d = getDraft(p);
    await saveProvider({
      ...p,
      enabled: d.enabled,
      baseUrl: d.baseUrl || undefined,
      apiKey: d.apiKey || undefined,
    });
    pushToast(tx('已保存 {0}', 'Saved {0}', [p.name]), 'success');
  };

  const handleTest = async (id: string) => {
    setTestingId(id);
    try {
      const res = await testProvider(id);
      setTestResults((prev) => ({
        ...prev,
        [id]: {
          ok: res.ok,
          message:
            res.message ??
            (res.ok
              ? `OK${res.modelCount ? ` (${res.modelCount} models)` : ''}`
              : 'Failed'),
        },
      }));
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [id]: { ok: false, message: err instanceof Error ? err.message : 'Test error' },
      }));
    } finally {
      setTestingId(null);
    }
  };

  const handleAddProvider = async () => {
    if (!newName.trim()) return;
    const id = `custom-${Date.now().toString(36)}`;
    await saveProvider({
      id,
      kind: newKind,
      name: newName.trim(),
      enabled: true,
      baseUrl: newBaseUrl.trim() || undefined,
      apiKey: newApiKey.trim() || undefined,
    });
    setNewName('');
    setNewApiKey('');
    setShowAddProvider(false);
    pushToast(tx('已添加供应商', 'Provider added'), 'success');
  };

  const filteredModels = models.filter((m) => {
    if (tab === 'agent') {
      if (m.modality !== 'text') return false;
    } else {
      if (m.modality === 'text') return false;
      if (modalityFilter !== 'all' && m.modality !== modalityFilter) return false;
    }
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      m.displayName.toLowerCase().includes(q) ||
      m.id.toLowerCase().includes(q) ||
      m.categories.some((c) => c.toLowerCase().includes(q))
    );
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }} data-testid="model-manager-panel">
      {/* OpenDesign Account Card */}
      <div className="otv-card otv-card-pad" style={{ background: 'var(--otv-surface-2)', gap: 10 }}>
        <div className="otv-form-row">
          <div>
            <div style={{ fontWeight: 600, fontSize: 14 }}>
              OpenDesign Cloud {tx('账号模式', 'Account Mode')}
            </div>
            <div className="otv-muted" style={{ fontSize: 12, marginTop: 2 }}>
              {accountStatus?.signedIn
                ? `${t.app.signedIn}: ${accountStatus.email ?? accountStatus.userId ?? 'OpenDesign'}`
                : tx('未登录时自动使用下方 BYOK (AtlasCloud / 自定义供应商) 密钥运行', 'Runs in BYOK mode below when signed out; sign in via vela CLI to unlock OpenDesign models')}
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Button
              type="button"
              variant="secondary"
              size="lg"
              icon={<RefreshCw size={13} aria-hidden="true" />}
              onClick={() => void refreshAccount()}
            >
              <span>{t.app.refresh}</span>
            </Button>
            {accountStatus?.signedIn ? (
              <Button
                type="button"
                variant="secondary"
                size="lg"
                icon={<LogOut size={13} aria-hidden="true" />}
                onClick={() => void logoutOpenDesign()}
              >
                <span>{t.app.signOut}</span>
              </Button>
            ) : (
              <Button
                type="button"
                variant="primary"
                size="lg"
                icon={<LogIn size={13} aria-hidden="true" />}
                onClick={() => void loginOpenDesign({ hookId: 'model_manager_signin' })}
              >
                <span>{t.app.signIn}</span>
              </Button>
            )}
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span className={`otv-badge ${accountStatus?.signedIn ? 'otv-badge-success' : ''}`}>
            {accountStatus?.signedIn ? 'OpenDesign Connected' : t.app.byokMode}
          </span>
          <span className="otv-badge">
            vela CLI: {accountStatus?.connectorInstalled ? accountStatus.connectorVersion ?? 'Ready' : 'Not detected'}
          </span>
        </div>
      </div>

      {/* Local MiniMax H3 (Free) Card */}
      <LocalH3Card />

      {/* Providers List */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="otv-form-row">
          <div style={{ fontWeight: 600, fontSize: 14 }}>
            {tx('模型供应商 (AtlasCloud & BYOK)', 'Model Providers (AtlasCloud & BYOK)')}
          </div>
          <Button
            type="button"
            variant="primary"
            size="lg"
            icon={<Plus size={14} aria-hidden="true" />}
            onClick={() => setShowAddProvider((v) => !v)}
            data-testid="add-provider-btn"
          >
            <span>{t.settings.addProvider}</span>
          </Button>
        </div>

        {showAddProvider && (
          <div className="otv-card otv-card-pad" style={{ background: 'var(--otv-surface-2)', gap: 10 }}>
            <div className="otv-grid-2">
              <div className="otv-form-stack">
                <label className="otv-muted" style={{ fontSize: 11 }}>
                  {tx('供应商名称', 'Provider Name')}
                </label>
                <input
                  className="otv-input"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="My OpenAI / Local vLLM"
                />
              </div>
              <div className="otv-form-stack">
                <label className="otv-muted" style={{ fontSize: 11 }}>
                  {tx('协议类型', 'Protocol Kind')}
                </label>
                <SelectDropdown
                  size="lg"
                  style={{ width: '100%' }}
                  value={newKind}
                  ariaLabel={tx('协议类型', 'Protocol Kind')}
                  onValueChange={(val) => setNewKind(val as ProviderKind)}
                  options={[
                    { value: 'openai-compatible', label: 'OpenAI-Compatible' },
                    { value: 'local-video', label: 'Local Video (MiniMax H3 / h3.c / ComfyUI)' },
                    { value: 'atlascloud', label: 'AtlasCloud' },
                    { value: 'fal', label: 'Fal.ai' },
                    { value: 'wavespeed', label: 'WaveSpeed' },
                  ]}
                />
              </div>
              <div className="otv-form-stack">
                <label className="otv-muted" style={{ fontSize: 11 }}>Base URL</label>
                <input
                  className="otv-input"
                  value={newBaseUrl}
                  onChange={(e) => setNewBaseUrl(e.target.value)}
                />
              </div>
              <div className="otv-form-stack">
                <label className="otv-muted" style={{ fontSize: 11 }}>API Key</label>
                <input
                  className="otv-input"
                  type="password"
                  value={newApiKey}
                  onChange={(e) => setNewApiKey(e.target.value)}
                  placeholder="sk-..."
                />
              </div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <Button type="button" variant="secondary" size="lg" onClick={() => setShowAddProvider(false)}>
                {t.app.cancel}
              </Button>
              <Button type="button" variant="primary" size="lg" onClick={() => void handleAddProvider()}>
                {t.app.create}
              </Button>
            </div>
          </div>
        )}

        {providers.map((p) => {
          const d = getDraft(p);
          const revealed = !!revealedKeys[p.id];
          const testRes = testResults[p.id];
          return (
            <div key={p.id} className="otv-card otv-card-pad" style={{ background: 'var(--otv-surface-2)', gap: 10 }}>
              <div className="otv-form-row">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <KeyRound size={15} className="otv-accent-text" />
                  <strong>{p.name}</strong>
                  <span className="otv-badge">{p.kind}</span>
                  {p.hasApiKey && !d.apiKey && (
                    <span className="otv-badge otv-badge-success">
                      Key: {p.apiKeyPreview ?? 'configured'}
                    </span>
                  )}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={d.enabled}
                      onChange={(e) => setDraft(p, { enabled: e.target.checked })}
                    />
                    <span>{d.enabled ? 'Enabled' : 'Disabled'}</span>
                  </label>

                  <Button
                    type="button"
                    variant="secondary"
                    size="lg"
                    loading={testingId === p.id}
                    icon={<Zap size={13} aria-hidden="true" />}
                    onClick={() => void handleTest(p.id)}
                  >
                    <span>{testingId === p.id ? t.settings.testing : t.settings.testConnection}</span>
                  </Button>

                  <Button
                    type="button"
                    variant="primary"
                    size="lg"
                    onClick={() => void handleSaveProvider(p)}
                  >
                    {t.settings.saveProvider}
                  </Button>

                  {p.id !== 'atlascloud' && p.id !== 'opendesign-account' && (
                    <IconButton
                      type="button"
                      variant="ghost"
                      size="lg"
                      onClick={() => void deleteProvider(p.id)}
                      aria-label={t.app.delete}
                      title={t.app.delete}
                      icon={<Trash2 size={14} aria-hidden="true" />}
                    />
                  )}
                </div>
              </div>

              {p.kind === 'opendesign-account' ? (
                <div className="otv-muted" style={{ fontSize: 12 }}>
                  {tx('通过上方 OpenDesign Cloud (Vela OAuth) 会话自动鉴权，无需手动填写 API Key。', 'Authenticated automatically via OpenDesign Cloud (Vela OAuth) session above.')}
                </div>
              ) : (
                <div className="otv-grid-2">
                  <div className="otv-form-stack">
                    <label className="otv-muted" style={{ fontSize: 11 }}>API Key</label>
                    <div className="otv-search-wrap" style={{ background: 'var(--otv-panel, var(--otv-inset))' }}>
                      <input
                        type={revealed ? 'text' : 'password'}
                        value={d.apiKey}
                        onChange={(e) => setDraft(p, { apiKey: e.target.value })}
                        placeholder={p.hasApiKey ? p.apiKeyPreview ?? '••••••••' : 'Enter API key...'}
                      />
                      <IconButton
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setRevealedKeys((prev) => ({ ...prev, [p.id]: !revealed }))}
                        aria-label={revealed ? (tx('隐藏密钥', 'Hide API key')) : (tx('显示密钥', 'Show API key'))}
                        icon={revealed ? <EyeOff size={13} aria-hidden="true" /> : <Eye size={13} aria-hidden="true" />}
                      />
                    </div>
                  </div>

                  <div className="otv-form-stack">
                    <label className="otv-muted" style={{ fontSize: 11 }}>Base URL</label>
                    <input
                      className="otv-input"
                      value={d.baseUrl}
                      onChange={(e) => setDraft(p, { baseUrl: e.target.value })}
                      placeholder={p.kind === 'atlascloud' ? 'https://api.atlascloud.ai' : 'https://api.openai.com/v1'}
                    />
                  </div>
                </div>
              )}

              {testRes && (
                <div className={`otv-badge ${testRes.ok ? 'otv-badge-success' : 'otv-badge-danger'}`}>
                  <CheckCircle2 size={12} />
                  <span>{testRes.message}</span>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Model Catalog Browser */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="otv-form-row" style={{ flexWrap: 'wrap' }}>
          <div className="otv-composer-pills">
            <Button
              type="button"
              variant="plain"
              className={cn('otv-pill', tab === 'agent' && 'active')}
              onClick={() => setTab('agent')}
            >
              {t.settings.agentModelsTab}
            </Button>
            <Button
              type="button"
              variant="plain"
              className={cn('otv-pill', tab === 'generation' && 'active')}
              onClick={() => setTab('generation')}
            >
              {t.settings.genModelsTab}
            </Button>

            {tab === 'generation' && (
              <>
                {(['all', 'image', 'video', 'audio'] as const).map((mod) => (
                  <Button
                    key={mod}
                    type="button"
                    variant="plain"
                    className={cn('otv-pill', modalityFilter === mod && 'active')}
                    onClick={() => setModalityFilter(mod)}
                  >
                    {mod.toUpperCase()}
                  </Button>
                ))}
              </>
            )}
          </div>

          <div className="otv-search-wrap" style={{ width: 240 }}>
            <Search size={14} className="otv-subtle" />
            <input
              type="text"
              placeholder={t.settings.searchModels}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 280, overflowY: 'auto' }}>
          {filteredModels.slice(0, 60).map((m) => {
            const savings = getCostSavingsBadge(m.costTier, m.priceUsd, m.modality);
            return (
              <div
                key={`${m.providerId}:${m.id}`}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  padding: '8px 12px',
                  borderRadius: 'var(--otv-radius-sm)',
                  background: 'var(--otv-surface-2)',
                  flexShrink: 0,
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <strong style={{ fontSize: 12 }}>{m.displayName}</strong>
                    <span className="otv-badge">{m.modality}</span>
                    {savings && (
                      <span className="otv-badge otv-badge-cyan">
                        <Sparkles size={10} />
                        {savings}
                      </span>
                    )}
                  </div>
                  <div
                    className="otv-subtle"
                    style={{ fontSize: 11, fontFamily: 'var(--otv-font-mono)', overflow: 'hidden', textOverflow: 'ellipsis' }}
                  >
                    {m.id}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                  {m.priceLabel && <span className="otv-badge otv-badge-gold">{m.priceLabel}</span>}
                  <span className="otv-badge">{m.providerId}</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
