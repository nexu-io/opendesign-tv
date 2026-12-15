import { useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  Eye,
  EyeOff,
  Filter,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Zap,
} from 'lucide-react';
import { Button } from 'open-design-ui/button';
import { cn } from 'open-design-ui/cn';
import { IconButton } from 'open-design-ui/icon-button';
import { Tabs, TabsIndicator, TabsList, TabsTrigger } from 'open-design-ui/tabs';
import { isModelAvailable } from '@shared/model-capabilities';
import type { ModelCatalogWarning, ModelModality, ProviderConfig, ProviderKind } from '@shared/types';
import { useAppStore } from '../../store/useAppStore';
import { LocalH3Card } from './LocalH3Card';
import { SelectDropdown } from '../common/SelectDropdown';
import { formatUsd, formatWorkspaceScope } from '../../utils/accountBilling';

import { tx } from '@/i18n/runtime';
type ModalityFilter = 'all' | ModelModality;

const PROVIDER_MONOGRAM: Record<string, string> = {
  'opendesign-account': 'OD',
  atlascloud: 'AC',
  fal: 'FL',
  wavespeed: 'WS',
  openrouter: 'OR',
  'new-api': 'NA',
  openai: 'OA',
  gemini: 'GM',
  deepseek: 'DS',
  comfyui: 'CF',
  'local-minimax-h3': 'H3',
};

function getProviderMonogram(provider: ProviderConfig): string {
  return PROVIDER_MONOGRAM[provider.id] ?? provider.name.slice(0, 2).toUpperCase();
}

export function ModelProvidersSection() {
  const locale = useAppStore((s) => s.locale);
  const isZh = locale === 'zh-CN';
  const providers = useAppStore((s) => s.providers);
  const models = useAppStore((s) => s.models);
  const modelWarnings = useAppStore((s) => s.modelWarnings);
  const accountStatus = useAppStore((s) => s.accountStatus);
  const userSettings = useAppStore((s) => s.userSettings);
  const saveProvider = useAppStore((s) => s.saveProvider);
  const deleteProvider = useAppStore((s) => s.deleteProvider);
  const testProvider = useAppStore((s) => s.testProvider);
  const refreshModels = useAppStore((s) => s.refreshModels);
  const setDefaultModel = useAppStore((s) => s.setDefaultModel);
  const setSettingsSection = useAppStore((s) => s.setSettingsSection);
  const pushToast = useAppStore((s) => s.pushToast);

  const [providerQuery, setProviderQuery] = useState('');
  const [onlyConfigured, setOnlyConfigured] = useState(false);
  const [selectedId, setSelectedId] = useState<string>(() => providers[0]?.id ?? 'opendesign-account');
  const [creating, setCreating] = useState(false);

  // Model list filters
  const [modality, setModality] = useState<ModalityFilter>('all');
  const [modelQuery, setModelQuery] = useState('');
  const [syncingModels, setSyncingModels] = useState(false);

  // BYOK provider draft edits
  const [draftKeys, setDraftKeys] = useState<Record<string, string>>({});
  const [draftUrls, setDraftUrls] = useState<Record<string, string>>({});
  const [revealKey, setRevealKey] = useState<Record<string, boolean>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);

  // Add custom provider form
  const [newName, setNewName] = useState('');
  const [newKind, setNewKind] = useState<ProviderKind>('openai-compatible');
  const [newBaseUrl, setNewBaseUrl] = useState('');
  const [newApiKey, setNewApiKey] = useState('');

  const isConfigured = (p: ProviderConfig): boolean => {
    if (p.kind === 'opendesign-account') return Boolean(accountStatus?.signedIn);
    if (p.kind === 'local-video') return Boolean(p.enabled && p.baseUrl);
    return Boolean(p.hasApiKey && p.enabled);
  };

  const filteredProviders = useMemo(() => {
    const q = providerQuery.trim().toLowerCase();
    return providers.filter((p) => {
      if (onlyConfigured && !isConfigured(p)) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q) ||
        (p.notes ?? '').toLowerCase().includes(q)
      );
    });
  }, [providers, providerQuery, onlyConfigured, accountStatus?.signedIn]);

  const activeProvider =
    providers.find((p) => p.id === selectedId) ?? filteredProviders[0] ?? providers[0] ?? null;

  const providerModels = useMemo(() => {
    if (!activeProvider) return [];
    const direct = models.filter((m) => m.providerId === activeProvider.id);
    // If provider is AtlasCloud or OpenDesign, show its models; if empty for other BYOK providers, show matching kind
    return direct;
  }, [models, activeProvider]);

  const modalityCounts = useMemo(() => {
    const counts: Record<ModalityFilter, number> = {
      all: providerModels.length,
      text: 0,
      image: 0,
      video: 0,
      audio: 0,
    };
    for (const m of providerModels) {
      if (m.modality in counts) {
        counts[m.modality] += 1;
      }
    }
    return counts;
  }, [providerModels]);

  const visibleModels = useMemo(() => {
    const q = modelQuery.trim().toLowerCase();
    return providerModels
      .filter((m) => {
        if (modality !== 'all' && m.modality !== modality) return false;
        if (!q) return true;
        return (
          m.name.toLowerCase().includes(q) ||
          m.id.toLowerCase().includes(q) ||
          (m.description ?? '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => Number(!isModelAvailable(a)) - Number(!isModelAvailable(b)));
  }, [providerModels, modality, modelQuery]);

  const activeProviderWarnings = useMemo(() => {
    if (!activeProvider) return [];
    if (activeProvider.kind === 'opendesign-account' && !accountStatus?.signedIn) return [];
    return modelWarnings.filter((w) => w.providerId === activeProvider.id);
  }, [modelWarnings, activeProvider, accountStatus?.signedIn]);

  const formatCatalogWarning = (warning: ModelCatalogWarning): string => {
    if (warning.code === 'missing_runtime_key') {
      return tx('当前 OpenDesign 登录凭证缺少文本模型密钥，暂无法同步文本模型。请前往「账号」重新登录后再点击「同步模型」。', 'OpenDesign credentials are missing the text model runtime key. Sign in again in Account settings, then sync models.');
    }
    if (warning.code === 'text_catalog_failed') {
      return tx('OpenDesign 文本模型目录同步失败，已保留已加载的媒体模型。请检查网络或重新登录后点击「同步模型」重试。', 'Failed to sync OpenDesign text models; loaded media models are preserved. Check your network or sign in again and retry.');
    }
    if (warning.code === 'media_catalog_failed') {
      return tx('OpenDesign 媒体模型目录同步失败，请稍后点击「同步模型」重试。', 'Failed to sync OpenDesign media models. Click Sync models to retry.');
    }
    return warning.message;
  };

  const handleSaveProvider = async (p: ProviderConfig) => {
    setSavingId(p.id);
    try {
      const nextKey = draftKeys[p.id];
      const nextUrl = draftUrls[p.id];
      await saveProvider({
        ...p,
        enabled: true,
        ...(nextKey?.trim() ? { apiKey: nextKey.trim() } : {}),
        ...(nextUrl !== undefined ? { baseUrl: nextUrl.trim() } : {}),
      });
      setDraftKeys((prev) => {
        const copy = { ...prev };
        delete copy[p.id];
        return copy;
      });
      pushToast(tx('已保存 {0}', 'Saved {0}', [p.name]), 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Save failed', 'error');
    } finally {
      setSavingId(null);
    }
  };

  const handleToggleEnabled = async (p: ProviderConfig) => {
    try {
      await saveProvider({ ...p, enabled: !p.enabled });
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Update failed', 'error');
    }
  };

  const handleTestProvider = async (p: ProviderConfig) => {
    setTestingId(p.id);
    try {
      const res = await testProvider(p.id);
      pushToast(
        res.ok
          ? tx('{0} 连接成功{2}', '{0} connected{1}', [p.name, res.modelCount ? ` (${res.modelCount} models)` : '', res.modelCount ? `（${res.modelCount} 个模型）` : ''])
          : res.message || (tx('连接失败', 'Connection failed')),
        res.ok ? 'success' : 'error',
      );
    } finally {
      setTestingId(null);
    }
  };

  const handleSyncModels = async () => {
    setSyncingModels(true);
    try {
      const ok = await refreshModels({ refresh: true });
      if (!ok) {
        pushToast(
          tx('模型目录同步失败，请稍后重试', 'Failed to sync model catalog. Please try again.'),
          'error',
        );
        return;
      }
      const activeWarnings = activeProvider
        ? useAppStore.getState().modelWarnings.filter((w) => w.providerId === activeProvider.id)
        : [];
      if (activeWarnings.length > 0) {
        pushToast(formatCatalogWarning(activeWarnings[0]), 'warning');
      } else {
        pushToast(tx('模型目录已刷新', 'Model catalog synced'), 'success');
      }
    } finally {
      setSyncingModels(false);
    }
  };

  const handleCreateProvider = async () => {
    if (!newName.trim()) {
      pushToast(tx('请输入供应商名称', 'Enter a provider name'), 'warning');
      return;
    }
    const slug =
      newName
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || `provider-${Date.now()}`;
    try {
      await saveProvider({
        id: slug,
        kind: newKind,
        name: newName.trim(),
        enabled: true,
        ...(newBaseUrl.trim() ? { baseUrl: newBaseUrl.trim() } : {}),
        ...(newApiKey.trim() ? { apiKey: newApiKey.trim() } : {}),
      });
      setSelectedId(slug);
      setCreating(false);
      setNewName('');
      setNewBaseUrl('');
      setNewApiKey('');
      pushToast(tx('已添加供应商', 'Provider added'), 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Failed to add provider', 'error');
    }
  };

  const handleDeleteProvider = async (p: ProviderConfig) => {
    await deleteProvider(p.id);
    setSelectedId(providers.find((x) => x.id !== p.id)?.id ?? 'opendesign-account');
    pushToast(tx('已移除 {0}', 'Removed {0}', [p.name]), 'info');
  };

  const modalityTabs: Array<{ id: ModalityFilter; label: string }> = [
    { id: 'all', label: tx('全部', 'All') },
    { id: 'text', label: tx('文本', 'Text') },
    { id: 'image', label: tx('图片', 'Image') },
    { id: 'video', label: tx('视频', 'Video') },
    { id: 'audio', label: tx('音频', 'Audio') },
  ];

  const isBuiltinProvider = (id: string) =>
    ['opendesign-account', 'atlascloud', 'fal', 'wavespeed', 'openrouter', 'new-api', 'openai', 'gemini', 'deepseek', 'comfyui', 'local-minimax-h3'].includes(id);

  return (
    <div className="otv-sc-split" data-testid="settings-providers-panel">
      {/* Middle Column: Searchable Provider List */}
      <div className="otv-sc-list-col">
        <div className="otv-sc-list-top">
          <div className="otv-sc-list-search-row">
            <div className="otv-sc-search-wrap">
              <Search size={13} />
              <input
                className="otv-sc-search-input"
                value={providerQuery}
                onChange={(e) => setProviderQuery(e.target.value)}
                placeholder={tx('搜索供应商...', 'Search providers...')}
              />
            </div>
            <IconButton
              type="button"
              variant={onlyConfigured ? 'primary' : 'secondary'}
              size="sm"
              title={tx('仅显示已配置', 'Filter configured only')}
              aria-label={tx('仅显示已配置', 'Filter configured only')}
              icon={<Filter size={13} aria-hidden="true" />}
              onClick={() => setOnlyConfigured((v) => !v)}
            />
          </div>
          <div className="otv-sc-list-meta">
            <span>
              {tx('全部供应商', 'All providers')} · {filteredProviders.length}
            </span>
          </div>
        </div>

        <div className="otv-sc-list-scroll">
          {filteredProviders.map((p) => {
            const configured = isConfigured(p);
            const active = !creating && activeProvider?.id === p.id;
            return (
              <Button
                key={p.id}
                type="button"
                variant="plain"
                className="otv-sc-list-item"
                data-active={active ? 'true' : 'false'}
                onClick={() => {
                  setCreating(false);
                  setSelectedId(p.id);
                  setModality('all');
                  setModelQuery('');
                }}
              >
                <span className="otv-sc-list-badge">{getProviderMonogram(p)}</span>
                <span className="otv-sc-list-item-name">{p.name}</span>
                {p.kind === 'opendesign-account' && (
                  <span className="otv-sc-pill">{tx('官方', 'Official')}</span>
                )}
                {configured && <span className="otv-sc-dot" title={tx('已配置', 'Configured')} />}
              </Button>
            );
          })}
        </div>

        <div className="otv-sc-list-footer">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="w-full"
            icon={<Plus size={14} aria-hidden="true" />}
            onClick={() => setCreating(true)}
          >
            <span>{tx('添加供应商', 'Add provider')}</span>
          </Button>
        </div>
      </div>

      {/* Right Column: Provider Detail or Add Provider Form */}
      <div className="otv-sc-detail-col">
        <div className="otv-sc-detail-inner">
          {creating ? (
            <>
              <div className="otv-sc-page-header">
                <h2 className="otv-sc-page-title">{tx('添加模型供应商', 'Add model provider')}</h2>
                <p className="otv-sc-page-desc">
                  {tx('接入自定义 OpenAI 兼容网关、fal.ai、WaveSpeedAI 或 AtlasCloud。配置后可在任意画布节点与 Agent 中选用。', 'Connect an OpenAI-compatible relay, fal.ai, WaveSpeedAI, or AtlasCloud endpoint for canvas nodes and Agents.')}
                </p>
              </div>
              <div className="otv-sc-card">
                <div className="otv-sc-card-pad">
                  <div className="otv-sc-form-grid">
                    <label className="otv-sc-field">
                      <span className="otv-sc-field-label">{tx('名称', 'Display name')}</span>
                      <input
                        className="otv-sc-input"
                        value={newName}
                        onChange={(e) => setNewName(e.target.value)}
                        placeholder="e.g. My Gateway"
                      />
                    </label>
                    <div className="otv-sc-field">
                      <span className="otv-sc-field-label">{tx('协议类型', 'Protocol')}</span>
                      <SelectDropdown
                        size="sm"
                        style={{ width: '100%' }}
                        value={newKind}
                        ariaLabel={tx('协议类型', 'Protocol')}
                        onValueChange={(val) => setNewKind(val as ProviderKind)}
                        options={[
                          { value: 'openai-compatible', label: 'OpenAI-Compatible' },
                          { value: 'local-video', label: 'Local Video (MiniMax H3 / h3.c / ComfyUI)' },
                          { value: 'atlascloud', label: 'AtlasCloud' },
                          { value: 'fal', label: 'fal.ai' },
                          { value: 'wavespeed', label: 'WaveSpeedAI' },
                        ]}
                      />
                    </div>
                    <label className="otv-sc-field">
                      <span className="otv-sc-field-label">Base URL</span>
                      <input
                        className="otv-sc-input"
                        value={newBaseUrl}
                        onChange={(e) => setNewBaseUrl(e.target.value)}
                        placeholder="https://api.example.com/v1"
                      />
                    </label>
                    <label className="otv-sc-field">
                      <span className="otv-sc-field-label">API Key</span>
                      <input
                        type="password"
                        className="otv-sc-input"
                        value={newApiKey}
                        onChange={(e) => setNewApiKey(e.target.value)}
                        placeholder="sk-..."
                      />
                    </label>
                  </div>
                  <div className="otv-sc-row-actions" style={{ justifyContent: 'flex-end' }}>
                    <Button type="button" variant="secondary" size="sm" onClick={() => setCreating(false)}>
                      {tx('取消', 'Cancel')}
                    </Button>
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      onClick={() => void handleCreateProvider()}
                    >
                      {tx('保存供应商', 'Save provider')}
                    </Button>
                  </div>
                </div>
              </div>
            </>
          ) : activeProvider ? (
            <>
              {/* Provider Header */}
              <div className="otv-sc-detail-header">
                <div className="otv-sc-detail-ident">
                  <span className="otv-sc-list-badge otv-sc-list-badge--lg">
                    {getProviderMonogram(activeProvider)}
                  </span>
                  <div style={{ minWidth: 0 }}>
                    <div className="otv-sc-detail-title-row">
                      <h2 className="otv-sc-detail-title">{activeProvider.name}</h2>
                      {activeProvider.kind === 'opendesign-account' && (
                        <span className="otv-sc-pill">{tx('官方', 'Official')}</span>
                      )}
                      {activeProvider.kind === 'opendesign-account' && accountStatus?.plan && (
                        <span className="otv-sc-pill">{accountStatus.plan}</span>
                      )}
                      {isConfigured(activeProvider) && (
                        <span className="otv-sc-pill otv-sc-pill--success">
                          {tx('已配置', 'Configured')}
                        </span>
                      )}
                    </div>
                    <p className="otv-sc-detail-sub">
                      {activeProvider.kind === 'opendesign-account'
                        ? accountStatus?.signedIn
                          ? (() => {
                              const scope = formatWorkspaceScope(accountStatus, isZh);
                              const scopeText = scope.isTeam
                                ? tx('团队工作区「{0}」', 'Team workspace “{0}”', [scope.displayName])
                                : scope.kindLabel;
                              const balText = accountStatus.billing
                                ? tx('余额 {0}', 'Balance {0}', [formatUsd(accountStatus.billing.balanceUsd)])
                                : undefined;
                              return [
                                accountStatus.email || accountStatus.displayName || 'OpenDesign',
                                scopeText,
                                balText,
                              ]
                                .filter(Boolean)
                                .join(' · ');
                            })()
                          : tx('登录 OpenDesign 账号后自动解锁全套文本、图片、视频与音频模型', 'Sign in with OpenDesign to use all text, image, video, and audio models automatically')
                        : activeProvider.notes || activeProvider.baseUrl || activeProvider.id}
                    </p>
                  </div>
                </div>

                <div className="otv-sc-row-actions">
                  {activeProvider.kind === 'opendesign-account' ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => setSettingsSection('account')}
                    >
                      <span>{tx('管理账号', 'Manage account')}</span>
                      <ArrowRight size={13} aria-hidden="true" />
                    </Button>
                  ) : (
                    <>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        loading={testingId === activeProvider.id}
                        icon={testingId === activeProvider.id ? undefined : <Zap size={13} aria-hidden="true" />}
                        onClick={() => void handleTestProvider(activeProvider)}
                      >
                        <span>
                          {testingId === activeProvider.id
                            ? tx('测试中...', 'Testing...')
                            : tx('测试连接', 'Test')}
                        </span>
                      </Button>
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        loading={savingId === activeProvider.id}
                        onClick={() => void handleSaveProvider(activeProvider)}
                      >
                        <span>
                          {savingId === activeProvider.id
                            ? tx('保存中...', 'Saving...')
                            : tx('保存配置', 'Save')}
                        </span>
                      </Button>
                    </>
                  )}
                </div>
              </div>

              {/* Local MiniMax H3 dedicated inline setup & doctor card */}
              {activeProvider.kind === 'local-video' && <LocalH3Card />}

              {/* BYOK Configuration Card (only for non-account & non-local-video providers) */}
              {activeProvider.kind !== 'opendesign-account' && activeProvider.kind !== 'local-video' && (
                <div className="otv-sc-card">
                  <div className="otv-sc-row">
                    <div className="otv-sc-row-info">
                      <div className="otv-sc-row-label">{tx('启用此供应商', 'Enable provider')}</div>
                      <div className="otv-sc-row-desc">
                        {tx('关闭后该供应商的模型不会参与自动路由', 'Disabled providers are excluded from automatic routing')}
                      </div>
                    </div>
                    <Button
                      type="button"
                      variant="plain"
                      role="switch"
                      aria-checked={activeProvider.enabled}
                      aria-label={tx('启用此供应商', 'Enable provider')}
                      className="otv-sc-switch"
                      onClick={() => void handleToggleEnabled(activeProvider)}
                    >
                      <span className="otv-sc-switch-thumb" />
                    </Button>
                  </div>
                  <div className="otv-sc-card-pad" style={{ borderTop: '1px solid var(--otv-border-subtle)' }}>
                    <div className="otv-sc-form-grid">
                      <label className="otv-sc-field">
                        <span className="otv-sc-field-label">
                          API Key{' '}
                          {activeProvider.apiKeyPreview ? (
                            <span style={{ color: 'var(--otv-success)', marginLeft: 4 }}>
                              ({activeProvider.apiKeyPreview})
                            </span>
                          ) : null}
                        </span>
                        <div className="otv-sc-input-wrap">
                          <input
                            type={revealKey[activeProvider.id] ? 'text' : 'password'}
                            value={draftKeys[activeProvider.id] ?? ''}
                            onChange={(e) =>
                              setDraftKeys((prev) => ({ ...prev, [activeProvider.id]: e.target.value }))
                            }
                            placeholder={
                              activeProvider.hasApiKey
                                ? tx('输入新 Key 以替换', 'Enter new key to replace')
                                : 'sk-...'
                            }
                          />
                          <IconButton
                            type="button"
                            variant="ghost"
                            size="xs"
                            aria-label={
                              revealKey[activeProvider.id]
                                ? tx('隐藏密钥', 'Hide API key')
                                : tx('显示密钥', 'Show API key')
                            }
                            icon={
                              revealKey[activeProvider.id] ? (
                                <EyeOff size={13} aria-hidden="true" />
                              ) : (
                                <Eye size={13} aria-hidden="true" />
                              )
                            }
                            onClick={() =>
                              setRevealKey((prev) => ({
                                ...prev,
                                [activeProvider.id]: !prev[activeProvider.id],
                              }))
                            }
                          />
                        </div>
                      </label>

                      <label className="otv-sc-field">
                        <span className="otv-sc-field-label">Base URL</span>
                        <input
                          className="otv-sc-input"
                          value={draftUrls[activeProvider.id] ?? activeProvider.baseUrl ?? ''}
                          onChange={(e) =>
                            setDraftUrls((prev) => ({ ...prev, [activeProvider.id]: e.target.value }))
                          }
                          placeholder="https://api.example.com/v1"
                        />
                      </label>
                    </div>

                    {!isBuiltinProvider(activeProvider.id) && (
                      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                        <Button
                          type="button"
                          variant="danger"
                          size="sm"
                          icon={<Trash2 size={13} aria-hidden="true" />}
                          onClick={() => void handleDeleteProvider(activeProvider)}
                        >
                          <span>{tx('删除供应商', 'Delete provider')}</span>
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Models Section */}
              <div className="otv-sc-section-bar">
                <h3 className="otv-sc-section-title">{tx('模型列表', 'Models')}</h3>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  loading={syncingModels}
                  icon={syncingModels ? undefined : <RefreshCw size={13} aria-hidden="true" />}
                  onClick={() => void handleSyncModels()}
                >
                  <span>
                    {syncingModels
                      ? tx('同步中...', 'Syncing...')
                      : tx('同步模型', 'Sync models')}
                  </span>
                </Button>
              </div>

              <div className="otv-sc-filter-bar">
                <Tabs
                  variant="pill"
                  size="sm"
                  value={modality}
                  onValueChange={(value) => setModality(value as typeof modality)}
                  className="otv-od-tabs-scroll"
                >
                  <TabsList aria-label={tx('模型模态筛选', 'Model modality filter')}>
                    <TabsIndicator />
                    {modalityTabs.map((tab) => (
                      <TabsTrigger key={tab.id} value={tab.id}>
                        <span>{tab.label}</span>
                        <span className="otv-sc-seg-count">{modalityCounts[tab.id]}</span>
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </Tabs>

                <div className="otv-sc-search-wrap" style={{ width: 220 }}>
                  <Search size={13} />
                  <input
                    className="otv-sc-search-input"
                    value={modelQuery}
                    onChange={(e) => setModelQuery(e.target.value)}
                    placeholder={tx('搜索模型...', 'Search models...')}
                  />
                </div>
              </div>

              {activeProviderWarnings.length > 0 && (
                <div
                  role="alert"
                  className="otv-sc-section-bar otv-go-notice"
                  data-testid="provider-catalog-warning"
                >
                  <div>
                    {activeProviderWarnings.map((warning) => (
                      <div key={`${warning.providerId}:${warning.code}`}>{formatCatalogWarning(warning)}</div>
                    ))}
                  </div>
                  {activeProvider.kind === 'opendesign-account' &&
                    activeProviderWarnings.some((w) => w.code === 'missing_runtime_key') && (
                      <Button
                        type="button"
                        variant="secondary"
                        size="xs"
                        onClick={() => setSettingsSection('account')}
                      >
                        {tx('前往账号设置', 'Account settings')}
                      </Button>
                    )}
                </div>
              )}

              {visibleModels.length > 0 ? (
                <div className="otv-sc-model-list">
                  {visibleModels.slice(0, 200).map((m) => {
                    const available = isModelAvailable(m);
                    const isDefault = available && userSettings.defaultModels?.[m.modality] === m.id;
                    const unavailableTitle =
                      m.disabledReason ||
                      (tx('当前账号或套餐暂不可用', 'Currently unavailable for this account or plan'));
                    return (
                      <div
                        key={`${m.providerId}:${m.id}`}
                        className={cn('otv-sc-model-row', !available && 'otv-sc-model-row--disabled')}
                        data-model-id={m.id}
                        data-available={available ? 'true' : 'false'}
                      >
                        <div className="otv-sc-model-main">
                          <div className="otv-sc-model-name">{m.name}</div>
                          <div className="otv-sc-model-meta">
                            {m.id}
                            {m.priceLabel ? ` · ${m.priceLabel}` : ''}
                            {!available && m.disabledReason ? ` · ${m.disabledReason}` : ''}
                          </div>
                        </div>
                        <div className="otv-sc-model-right">
                          {!available && (
                            <span
                              className="otv-sc-pill otv-sc-pill--disabled"
                              title={unavailableTitle}
                              data-testid="model-unavailable-badge"
                            >
                              {tx('不可用', 'Unavailable')}
                            </span>
                          )}
                          <span className="otv-sc-pill">
                            {m.modality.charAt(0).toUpperCase() + m.modality.slice(1)}
                          </span>
                          <Button
                            type="button"
                            variant="secondary"
                            size="xs"
                            disabled={!available}
                            title={!available ? unavailableTitle : undefined}
                            className="otv-sc-default-btn"
                            data-default={isDefault ? 'true' : 'false'}
                            style={
                              isDefault
                                ? {
                                    background: 'var(--otv-success-soft)',
                                    color: 'var(--otv-success)',
                                    borderColor: 'transparent',
                                  }
                                : undefined
                            }
                            onClick={async () => {
                              if (!available) return;
                              const saved = await setDefaultModel(m.modality, m.id);
                              if (saved) {
                                const modalityLabelZh: Record<ModelModality, string> = {
                                  text: '文本',
                                  image: '图片',
                                  video: '视频',
                                  audio: '音频',
                                };
                                pushToast(
                                  tx('已设 {0} 为默认{2}模型', 'Set {0} as default {1} model', [m.name, m.modality, modalityLabelZh[m.modality]]),
                                  'success',
                                );
                              }
                            }}
                          >
                            {isDefault ? (
                              <>
                                <Check size={12} aria-hidden="true" />
                                <span>{tx('默认', 'Default')}</span>
                              </>
                            ) : (
                              <span>{tx('设为默认', 'Use model')}</span>
                            )}
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="otv-sc-card">
                  <div className="otv-sc-empty">
                    {activeProvider.kind === 'opendesign-account' && !accountStatus?.signedIn
                      ? tx('登录后点击「同步模型」即可加载 OpenDesign 全套多模态模型。', 'Sign in and click Sync models to load the OpenDesign catalog.')
                      : tx('当前筛选条件下暂无模型。填写 API Key 并点击「同步模型」以拉取列表。', 'No models match this filter. Save an API key and click Sync models to fetch available models.')}
                  </div>
                </div>
              )}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
