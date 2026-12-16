import { useMemo, useRef, useState } from 'react';
import RiAddLine from 'open-design-ui/icons/add-line';
import RiArrowRightLine from 'open-design-ui/icons/arrow-right-line';
import RiCheckLine from 'open-design-ui/icons/check-line';
import RiDeleteBinLine from 'open-design-ui/icons/delete-bin-line';
import RiEyeLine from 'open-design-ui/icons/eye-line';
import RiEyeOffLine from 'open-design-ui/icons/eye-off-line';
import RiFilter3Line from 'open-design-ui/icons/filter-3-line';
import RiFlashlightLine from 'open-design-ui/icons/flashlight-line';
import RiRefreshLine from 'open-design-ui/icons/refresh-line';
import { Button } from 'open-design-ui/button';
import { cn } from 'open-design-ui/cn';
import { IconButton } from 'open-design-ui/icon-button';
import { Tabs, TabsIndicator, TabsList, TabsTrigger } from 'open-design-ui/tabs';
import { SearchField } from '../common/SearchField';
import { isModelAvailable } from '@shared/model-capabilities';
import { formatLocalApiError, formatProviderTestFailureMessage } from '@shared/provider-errors';
import type { ModelCatalogWarning, ModelDescriptor, ModelModality, ProviderConfig, ProviderKind, ProviderTestInput } from '@shared/types';
import { api } from '../../api/client';
import { modelKey } from '../../platform/models';
import { planLabel, useAppStore } from '../../store/useAppStore';
import { LocalH3Card } from './LocalH3Card';
import { ModelAvatar, ProviderAvatar } from '../common/BrandIcons';
import { TextTargetLabel, useTextTarget } from '../agent/TextService';
import { SelectDropdown } from '../common/SelectDropdown';
import { formatUsd, formatWorkspaceScope } from '../../utils/accountBilling';

type ModalityFilter = 'all' | ModelModality;

export function ModelProvidersSection() {
  const locale = useAppStore((s) => s.locale);
  const isZh = locale === 'zh-CN';
  const providers = useAppStore((s) => s.providers);
  const models = useAppStore((s) => s.models);
  const modelsStatus = useAppStore((s) => s.modelsStatus);
  const modelWarnings = useAppStore((s) => s.modelWarnings);
  const accountStatus = useAppStore((s) => s.accountStatus);
  const plan = useAppStore(planLabel);
  const defaults = useAppStore((s) => s.modelDefaults);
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
  const [creatingSubmitting, setCreatingSubmitting] = useState(false);
  const creatingSubmittingRef = useRef(false);

  // Model list filters
  const [modality, setModality] = useState<ModalityFilter>('all');
  const [modelQuery, setModelQuery] = useState('');
  const [pending, setPending] = useState<'test' | 'sync'>();
  const requestId = useRef(0);
  const [feedback, setFeedback] = useState<{
    id: string; ok: boolean; message: string; models?: ModelDescriptor[]; preview?: boolean;
  }>();

  const resetFeedback = () => {
    requestId.current++;
    setPending(undefined);
    setFeedback(undefined);
  };

  // BYOK provider draft edits
  const [drafts, setDrafts] = useState<Record<string, ProviderTestInput>>({});
  const [revealedId, setRevealedId] = useState<string>();
  const [savingId, setSavingId] = useState<string | null>(null);
  const savingIdRef = useRef<string | null>(null);
  const mutating = savingId !== null || creatingSubmitting;

  const getDraft = (provider: ProviderConfig): ProviderTestInput => Object.hasOwn(drafts, provider.id)
    ? drafts[provider.id] : { expectedKind: provider.kind, expectedBaseUrl: provider.baseUrl };

  const editDraft = (provider: ProviderConfig, patch: Pick<ProviderTestInput, 'apiKey' | 'baseUrl'>) => {
    resetFeedback();
    setDrafts({ ...drafts, [provider.id]: { ...getDraft(provider), ...patch } });
  };

  const clearDraft = (id: string) => setDrafts(previous => {
    if (previous[id] !== drafts[id]) return previous;
    const copy = { ...previous };
    delete copy[id];
    return copy;
  });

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
  const textTarget = useTextTarget(activeProvider?.id);

  const result = feedback?.id === activeProvider?.id ? feedback : undefined;
  const providerModels = useMemo(() => result?.models ??
    models.filter((model) => model.providerId === activeProvider?.id), [models, activeProvider, result]);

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
    return modelWarnings.filter((w) => w.providerId === activeProvider.id && w.code !== 'provider_catalog_failed');
  }, [modelWarnings, activeProvider, accountStatus?.signedIn]);

  const formatCatalogWarning = (warning: ModelCatalogWarning): string => {
    if (warning.code === 'provider_catalog_failed') {
      return isZh ? '模型目录同步失败，请检查 API Key 和网络连接。' : 'Catalog sync failed. Check your API key and connection.';
    }
    if (warning.code === 'missing_runtime_key') {
      return isZh
        ? '当前 OpenDesign 登录凭证缺少文本模型密钥，暂无法同步文本模型。请前往「账号」重新登录后再点击「同步模型」。'
        : 'OpenDesign credentials are missing the text model runtime key. Sign in again in Account settings, then sync models.';
    }
    if (warning.code === 'text_catalog_failed') {
      return isZh
        ? 'OpenDesign 文本模型目录同步失败，已保留已加载的媒体模型。请检查网络或重新登录后点击「同步模型」重试。'
        : 'Failed to sync OpenDesign text models; loaded media models are preserved. Check your network or sign in again and retry.';
    }
    if (warning.code === 'media_catalog_failed') {
      return isZh
        ? 'OpenDesign 媒体模型目录同步失败，请稍后点击「同步模型」重试。'
        : 'Failed to sync OpenDesign media models. Click Sync models to retry.';
    }
    return warning.message;
  };

  const handleSaveProvider = async (p: ProviderConfig) => {
    if (savingIdRef.current !== null || creatingSubmittingRef.current) return;
    resetFeedback();
    const current = requestId.current;
    savingIdRef.current = p.id;
    setSavingId(p.id);
    try {
      const { apiKey: nextKey, baseUrl: nextUrl, ...expected } = getDraft(p);
      await saveProvider({
        id: p.id,
        ...expected,
        enabled: true,
        ...(nextKey?.trim() ? { apiKey: nextKey.trim() } : {}),
        ...(nextUrl !== undefined ? { baseUrl: nextUrl.trim() } : {}),
      });
      clearDraft(p.id);
      if (requestId.current !== current) return;
      setFeedback({ id: p.id, ok: true, message: isZh ? `已保存 ${p.name}` : `Saved ${p.name}` });
    } catch (err) {
      if (requestId.current !== current) return;
      setFeedback({
        id: p.id,
        ok: false,
        message: formatLocalApiError(err, isZh, isZh ? '保存失败' : 'Save failed'),
      });
    } finally {
      savingIdRef.current = null;
      setSavingId(null);
    }
  };

  const handleToggleEnabled = async (p: ProviderConfig) => {
    if (savingIdRef.current !== null || creatingSubmittingRef.current) return;
    resetFeedback();
    const current = requestId.current;
    savingIdRef.current = p.id;
    setSavingId(p.id);
    try {
      await saveProvider({ id: p.id, expectedKind: p.kind, expectedBaseUrl: p.baseUrl, enabled: !p.enabled });
    } catch (err) {
      if (requestId.current !== current) return;
      setFeedback({
        id: p.id,
        ok: false,
        message: formatLocalApiError(err, isZh, isZh ? '更新状态失败' : 'Update failed'),
      });
    } finally {
      savingIdRef.current = null;
      setSavingId(null);
    }
  };

  const handleProviderAction = async (provider: ProviderConfig, action: 'test' | 'sync') => {
    const { id, kind, name } = provider;
    const fields = getDraft(provider);
    const apiKey = fields.apiKey?.trim() || undefined;
    const baseUrl = fields.baseUrl?.trim();
    const draft = Boolean(apiKey || (baseUrl !== undefined && baseUrl !== (provider.baseUrl ?? '')));
    const media = kind === 'fal' || kind === 'wavespeed';
    const preview = draft || (media && (!provider.enabled || id !== kind));
    const current = ++requestId.current;
    setPending(action);
    setFeedback(undefined);
    try {
      if (media && !apiKey && !provider.hasApiKey) {
        setFeedback({ id, ok: false, message: isZh ? `请先填写 ${name} 的 API Key。` : `Enter the API Key for ${name}.` });
        return;
      }
      const synced = isZh ? '模型目录已刷新' : 'Model catalog synced';
      if (action === 'sync' && !preview) {
        const refreshed = await refreshModels({ refresh: true });
        if (requestId.current !== current) return;
        const state = useAppStore.getState();
        const warning = state.modelWarnings.find(item => item.providerId === id);
        const ok = refreshed && !warning && state.models.some(model => model.providerId === id && isModelAvailable(model));
        const failure = isZh ? '模型目录同步失败，请检查密钥或网络。' : 'Sync failed. Check your key or network.';
        setFeedback({ id, ok, message: warning ? formatCatalogWarning(warning) : ok ? synced : failure });
        return;
      }
      const input = { ...fields, apiKey, baseUrl };
      const response = action === 'sync'
        ? await api.testProvider(id, { ...input, catalogOnly: true })
        : await testProvider(id, input);
      if (requestId.current !== current) return;
      const connected = kind === 'atlascloud' && apiKey ? (isZh ? '已获取模型目录，未测试生成权限' : 'Catalog reachable. Generation access untested')
        : isZh ? `${name} 连接成功` : `${name} connected`;
      const count = response.modelCount === undefined ? '' : isZh ? `（${response.modelCount} 个模型）` : ` (${response.modelCount} models)`;
      const hint = (preview && response.models ? (isZh ? '。当前仅预览。' : '. Preview only.') : '') +
        (kind === 'fal' ? (isZh ? ' 仅验证模型目录，未测试生成队列。' : ' Catalog only. Generation queue untested.') : '');
      const failureMessage = media && isZh && !response.errorCode
        ? '无法获取模型，请检查 API Key 和网络连接。'
        : formatProviderTestFailureMessage(response, {
            providerKind: kind,
            baseUrl: baseUrl ?? provider.baseUrl,
            isZh,
          });
      setFeedback({
        id, ok: response.ok, models: response.models, preview,
        message: response.ok ? (action === 'sync' ? synced : connected) + count + hint : failureMessage,
      });
    } catch (error) {
      if (requestId.current === current) {
        setFeedback({
          id,
          ok: false,
          message: formatLocalApiError(
            error,
            isZh,
            isZh ? '连接测试失败，请确认本地 OpenDesign TV 服务正在运行后重试。' : 'Connection test failed.',
          ),
        });
      }
    } finally {
      if (requestId.current === current) setPending(undefined);
    }
  };

  const handleCreateProvider = async () => {
    if (creatingSubmittingRef.current || savingIdRef.current !== null) return;
    const trimmedName = newName.trim();
    if (!trimmedName) {
      pushToast(isZh ? '请输入供应商名称' : 'Enter a provider name', 'warning');
      return;
    }
    const slug =
      trimmedName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || `provider-${Date.now()}`;
    creatingSubmittingRef.current = true;
    setCreatingSubmitting(true);
    try {
      await saveProvider({
        id: slug,
        createOnly: true,
        kind: newKind,
        name: trimmedName,
        enabled: true,
        ...(newBaseUrl.trim() ? { baseUrl: newBaseUrl.trim() } : {}),
        ...(newApiKey.trim() ? { apiKey: newApiKey.trim() } : {}),
      });
      resetFeedback();
      setSelectedId(slug);
      setCreating(false);
      setNewName('');
      setNewBaseUrl('');
      setNewApiKey('');
      pushToast(isZh ? '已添加供应商' : 'Provider added', 'success');
    } catch (err) {
      pushToast(
        formatLocalApiError(err, isZh, isZh ? '添加供应商失败' : 'Failed to add provider'),
        'error',
      );
    } finally {
      creatingSubmittingRef.current = false;
      setCreatingSubmitting(false);
    }
  };

  const handleDeleteProvider = async (p: ProviderConfig) => {
    if (savingIdRef.current !== null || creatingSubmittingRef.current) return;
    savingIdRef.current = p.id;
    setSavingId(p.id);
    try {
      await deleteProvider(p.id);
      clearDraft(p.id);
      resetFeedback();
      const remaining = useAppStore.getState().providers;
      setSelectedId((prev) =>
        prev === p.id ? (remaining.find((x) => x.id !== p.id)?.id ?? 'opendesign-account') : prev,
      );
      pushToast(isZh ? `已移除 ${p.name}` : `Removed ${p.name}`, 'info');
    } catch (err) {
      pushToast(
        formatLocalApiError(err, isZh, isZh ? '删除供应商失败' : 'Failed to remove provider'),
        'error',
      );
    } finally {
      savingIdRef.current = null;
      setSavingId(null);
    }
  };

  const modalityTabs: Array<{ id: ModalityFilter; label: string }> = [
    { id: 'all', label: isZh ? '全部' : 'All' },
    { id: 'text', label: isZh ? '文本' : 'Text' },
    { id: 'image', label: isZh ? '图片' : 'Image' },
    { id: 'video', label: isZh ? '视频' : 'Video' },
    { id: 'audio', label: isZh ? '音频' : 'Audio' },
  ];

  const isBuiltinProvider = (id: string) =>
    ['opendesign-account', 'atlascloud', 'fal', 'wavespeed', 'openrouter', 'new-api', 'openai', 'gemini', 'deepseek', 'comfyui', 'local-minimax-h3'].includes(id);

  return (
    <div className="otv-sc-split" data-testid="settings-providers-panel">
      {/* Middle Column: Searchable Provider List */}
      <div className="otv-sc-list-col">
        <div className="otv-sc-list-top">
          <div className="otv-sc-list-search-row">
            <SearchField className="otv-sc-search-wrap">
              <input
                value={providerQuery}
                onChange={(e) => setProviderQuery(e.target.value)}
                placeholder={isZh ? '搜索供应商...' : 'Search providers...'}
              />
            </SearchField>
            <IconButton
              type="button"
              variant={onlyConfigured ? 'primary' : 'secondary'}
              size="sm"
              title={isZh ? '仅显示已配置' : 'Filter configured only'}
              aria-label={isZh ? '仅显示已配置' : 'Filter configured only'}
              icon={<RiFilter3Line size={13} aria-hidden="true" />}
              onClick={() => setOnlyConfigured((v) => !v)}
            />
          </div>
          <div className="otv-sc-list-meta">
            <span>
              {isZh ? '全部供应商' : 'All providers'} · {filteredProviders.length}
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
                disabled={mutating}
                onClick={() => {
                  if (savingIdRef.current !== null || creatingSubmittingRef.current) return;
                  resetFeedback();
                  setCreating(false);
                  setSelectedId(p.id);
                  setModality('all');
                  setModelQuery('');
                }}
              >
                <ProviderAvatar provider={p} size="sm" />
                <span className="otv-sc-list-item-name">{p.name}</span>
                {p.kind === 'opendesign-account' && (
                  <span className="otv-sc-pill">{isZh ? '官方' : 'Official'}</span>
                )}
                {configured && <span className="otv-sc-dot" title={isZh ? '已配置' : 'Configured'} />}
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
            disabled={mutating}
            icon={<RiAddLine size={14} aria-hidden="true" />}
            onClick={() => setCreating(true)}
          >
            <span>{isZh ? '添加供应商' : 'Add provider'}</span>
          </Button>
        </div>
      </div>

      {/* Right Column: Provider Detail or Add Provider Form */}
      <div className="otv-sc-detail-col">
        <div className="otv-sc-detail-inner">
          {creating ? (
            <>
              <div className="otv-sc-page-header">
                <h2 className="otv-sc-page-title">{isZh ? '添加模型供应商' : 'Add model provider'}</h2>
                <p className="otv-sc-page-desc">
                  {isZh
                    ? '接入自定义 OpenAI 兼容网关、fal.ai、WaveSpeedAI 或 AtlasCloud。配置后可在任意画布节点与 Agent 中选用。'
                    : 'Connect an OpenAI-compatible relay, fal.ai, WaveSpeedAI, or AtlasCloud endpoint for canvas nodes and Agents.'}
                </p>
              </div>
              <div className="otv-sc-card">
                <div className="otv-sc-card-pad">
                  <div className="otv-sc-form-grid">
                    <label className="otv-sc-field">
                      <span className="otv-sc-field-label">{isZh ? '名称' : 'Display name'}</span>
                      <input
                        className="otv-sc-input"
                        value={newName}
                        disabled={creatingSubmitting}
                        onChange={(e) => setNewName(e.target.value)}
                        placeholder="e.g. My Gateway"
                      />
                    </label>
                    <div className="otv-sc-field">
                      <span className="otv-sc-field-label">{isZh ? '协议类型' : 'Protocol'}</span>
                      <SelectDropdown
                        style={{ width: '100%' }}
                        value={newKind}
                        disabled={creatingSubmitting}
                        ariaLabel={isZh ? '协议类型' : 'Protocol'}
                        onValueChange={(val) => setNewKind(val as ProviderKind)}
                        options={[
                          { value: 'openai-compatible', label: 'OpenAI-Compatible', icon: <ProviderAvatar providerId="openai" size="xs" /> },
                          { value: 'local-video', label: 'Local Video (MiniMax H3 / h3.c / ComfyUI)', icon: <ProviderAvatar providerId="minimax" size="xs" /> },
                          { value: 'atlascloud', label: 'AtlasCloud', icon: <ProviderAvatar providerId="atlascloud" size="xs" /> },
                          { value: 'fal', label: 'fal.ai', icon: <ProviderAvatar providerId="fal" size="xs" /> },
                          { value: 'wavespeed', label: 'WaveSpeedAI', icon: <ProviderAvatar providerId="wavespeed" size="xs" /> },
                        ]}
                      />
                    </div>
                    <label className="otv-sc-field">
                      <span className="otv-sc-field-label">Base URL</span>
                      <input
                        className="otv-sc-input"
                        value={newBaseUrl}
                        disabled={creatingSubmitting}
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
                        disabled={creatingSubmitting}
                        onChange={(e) => setNewApiKey(e.target.value)}
                        placeholder="sk-..."
                      />
                    </label>
                  </div>
                  <div className="otv-sc-row-actions" style={{ justifyContent: 'flex-end' }}>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={creatingSubmitting}
                      onClick={() => setCreating(false)}
                    >
                      {isZh ? '取消' : 'Cancel'}
                    </Button>
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      disabled={creatingSubmitting}
                      loading={creatingSubmitting}
                      data-testid="create-provider-submit-btn"
                      onClick={() => void handleCreateProvider()}
                    >
                      <span>
                        {creatingSubmitting
                          ? isZh
                            ? '保存中...'
                            : 'Saving...'
                          : isZh
                            ? '保存供应商'
                            : 'Save provider'}
                      </span>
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
                  <ProviderAvatar provider={activeProvider} size="lg" />
                  <div style={{ minWidth: 0 }}>
                    <div className="otv-sc-detail-title-row">
                      <h2 className="otv-sc-detail-title">{activeProvider.name}</h2>
                      {activeProvider.kind === 'opendesign-account' && (
                        <span className="otv-sc-pill">{isZh ? '官方' : 'Official'}</span>
                      )}
                      {activeProvider.kind === 'opendesign-account' && plan && (
                        <span className="otv-sc-pill">{plan}</span>
                      )}
                      {isConfigured(activeProvider) && (
                        <span className="otv-sc-pill otv-sc-pill--success">
                          {isZh ? '已配置' : 'Configured'}
                        </span>
                      )}
                    </div>
                    <p className="otv-sc-detail-sub">
                      {activeProvider.kind === 'opendesign-account'
                        ? accountStatus?.signedIn
                          ? (() => {
                              const scope = formatWorkspaceScope(accountStatus, isZh);
                              const scopeText = scope.isTeam
                                ? isZh
                                  ? `团队工作区「${scope.displayName}」`
                                  : `Team workspace “${scope.displayName}”`
                                : scope.kindLabel;
                              const balText = accountStatus.billing
                                ? isZh
                                  ? `余额 ${formatUsd(accountStatus.billing.balanceUsd)}`
                                  : `Balance ${formatUsd(accountStatus.billing.balanceUsd)}`
                                : undefined;
                              return [
                                accountStatus.email || accountStatus.displayName || 'OpenDesign',
                                scopeText,
                                balText,
                              ]
                                .filter(Boolean)
                                .join(' · ');
                            })()
                          : isZh
                            ? '登录 OpenDesign 账号后自动解锁全套文本、图片、视频与音频模型'
                            : 'Sign in with OpenDesign to use all text, image, video, and audio models automatically'
                        : activeProvider.notes || activeProvider.id}
                    </p>
                    {textTarget && <TextTargetLabel target={textTarget} isZh={isZh} />}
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
                      <span>{isZh ? '管理账号' : 'Manage account'}</span>
                      <RiArrowRightLine size={13} aria-hidden="true" />
                    </Button>
                  ) : (
                    <>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={!!pending || mutating}
                        loading={pending === 'test'}
                        icon={pending === 'test' ? undefined : <RiFlashlightLine size={13} aria-hidden="true" />}
                        onClick={() => void handleProviderAction(activeProvider, 'test')}
                      >
                        <span>
                          {pending === 'test'
                            ? isZh
                              ? '测试中...'
                              : 'Testing...'
                            : isZh
                              ? '测试连接'
                              : 'Test'}
                        </span>
                      </Button>
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        disabled={mutating}
                        loading={savingId === activeProvider.id}
                        onClick={() => void handleSaveProvider(activeProvider)}
                      >
                        <span>
                          {savingId === activeProvider.id
                            ? isZh
                              ? '保存中...'
                              : 'Saving...'
                            : isZh
                              ? '保存配置'
                              : 'Save'}
                        </span>
                      </Button>
                    </>
                  )}
                </div>
              </div>

              {result && (
                <div role={result.ok ? 'status' : 'alert'} className={cn('otv-go-notice', result.ok ? 'otv-go-success' : 'otv-sc-provider-error')}>
                  {result.message}
                </div>
              )}

              {/* Local MiniMax H3 dedicated inline setup & doctor card */}
              {activeProvider.kind === 'local-video' && <LocalH3Card />}

              {/* BYOK Configuration Card (only for non-account & non-local-video providers) */}
              {activeProvider.kind !== 'opendesign-account' && activeProvider.kind !== 'local-video' && (
                <div className="otv-sc-card">
                  <div className="otv-sc-row">
                    <div className="otv-sc-row-info">
                      <div className="otv-sc-row-label">{isZh ? '启用此供应商' : 'Enable provider'}</div>
                      <div className="otv-sc-row-desc">
                        {isZh
                          ? '关闭后该供应商的模型不会参与自动路由'
                          : 'Disabled providers are excluded from automatic routing'}
                      </div>
                    </div>
                    <Button
                      type="button"
                      variant="plain"
                      role="switch"
                      aria-checked={activeProvider.enabled}
                      aria-label={isZh ? '启用此供应商' : 'Enable provider'}
                      disabled={mutating}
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
                            <span style={{ color: 'var(--otv-success)', marginLeft: 'var(--od-space-4)' }}>
                              ({activeProvider.apiKeyPreview})
                            </span>
                          ) : null}
                        </span>
                        <div className="otv-sc-input-wrap">
                          <input
                            type={revealedId === activeProvider.id ? 'text' : 'password'}
                            value={getDraft(activeProvider).apiKey ?? ''}
                            disabled={savingId === activeProvider.id}
                            onChange={(event) => editDraft(activeProvider, { apiKey: event.target.value })}
                            placeholder={
                              activeProvider.hasApiKey
                                ? isZh
                                  ? '输入新 Key 以替换'
                                  : 'Enter new key to replace'
                                : 'sk-...'
                            }
                          />
                          <IconButton
                            type="button"
                            variant="ghost"
                            size="xs"
                            aria-label={
                              revealedId === activeProvider.id
                                ? isZh
                                  ? '隐藏密钥'
                                  : 'Hide API key'
                                : isZh
                                  ? '显示密钥'
                                  : 'Show API key'
                            }
                            icon={
                              revealedId === activeProvider.id ? (
                                <RiEyeOffLine size={13} aria-hidden="true" />
                              ) : (
                                <RiEyeLine size={13} aria-hidden="true" />
                              )
                            }
                            onClick={() => setRevealedId(revealedId === activeProvider.id ? undefined : activeProvider.id)}
                          />
                        </div>
                      </label>

                      <label className="otv-sc-field">
                        <span className="otv-sc-field-label">Base URL</span>
                        <input
                          className="otv-sc-input"
                          value={getDraft(activeProvider).baseUrl ?? activeProvider.baseUrl ?? ''}
                          disabled={savingId === activeProvider.id}
                          onChange={(event) => editDraft(activeProvider, { baseUrl: event.target.value })}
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
                          disabled={mutating}
                          icon={<RiDeleteBinLine size={13} aria-hidden="true" />}
                          onClick={() => void handleDeleteProvider(activeProvider)}
                        >
                          <span>{isZh ? '删除供应商' : 'Delete provider'}</span>
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Models Section */}
              <div className="otv-sc-section-bar">
                <h3 className="otv-sc-section-title">{isZh ? '模型列表' : 'Models'}</h3>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={!!pending || mutating}
                  loading={pending === 'sync'}
                  icon={pending === 'sync' ? undefined : <RiRefreshLine size={13} aria-hidden="true" />}
                  onClick={() => void handleProviderAction(activeProvider, 'sync')}
                >
                  <span>
                    {pending === 'sync'
                      ? isZh
                        ? '同步中...'
                        : 'Syncing...'
                      : isZh
                        ? '同步模型'
                        : 'Sync models'}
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
                  <TabsList aria-label={isZh ? '模型模态筛选' : 'Model modality filter'}>
                    <TabsIndicator />
                    {modalityTabs.map((tab) => (
                      <TabsTrigger key={tab.id} value={tab.id}>
                        <span>{tab.label}</span>
                        <span className="otv-sc-seg-count">{modalityCounts[tab.id]}</span>
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </Tabs>

                <SearchField className="otv-sc-search-wrap otv-sc-model-search">
                  <input
                    value={modelQuery}
                    onChange={(e) => setModelQuery(e.target.value)}
                    placeholder={isZh ? '搜索模型...' : 'Search models...'}
                  />
                </SearchField>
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
                        {isZh ? '前往账号设置' : 'Account settings'}
                      </Button>
                    )}
                </div>
              )}

              {visibleModels.length > 0 ? (
                <div className="otv-sc-model-list">
                  {visibleModels.slice(0, 200).map((m) => {
                    const available = isModelAvailable(m);
                    const isDefault = available && defaults[m.modality] === modelKey(m);
                    const unavailableTitle =
                      m.disabledReason ||
                      (isZh ? '当前账号或套餐暂不可用' : 'Currently unavailable for this account or plan');
                    return (
                      <div
                        key={`${m.providerId}:${m.id}`}
                        className={cn('otv-sc-model-row', !available && 'otv-sc-model-row--disabled')}
                        data-model-id={m.id}
                        data-available={available ? 'true' : 'false'}
                      >
                        <ModelAvatar modelId={m.id} providerId={activeProvider.id} size="md" />
                        <div className="otv-sc-model-main">
                          <div className="otv-sc-model-name">{m.name}</div>
                          <div className="otv-sc-model-meta">
                            {m.id}
                            {m.priceLabel
                              ? ` · ${m.priceLabel === 'TBD' && isZh ? '估价待定' : m.priceLabel}`
                              : ''}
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
                              {isZh ? '不可用' : 'Unavailable'}
                            </span>
                          )}
                          <span className="otv-sc-pill">
                            {isZh
                              ? m.modality === 'text'
                                ? '文本'
                                : m.modality === 'image'
                                  ? '图片'
                                  : m.modality === 'video'
                                    ? '视频'
                                    : m.modality === 'audio'
                                      ? '音频'
                                      : m.modality
                              : m.modality.charAt(0).toUpperCase() + m.modality.slice(1)}
                          </span>
                          <Button
                            type="button"
                            variant="secondary"
                            size="xs"
                            disabled={!available || result?.preview}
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
                              const saved = await setDefaultModel(m);
                              if (saved) {
                                const modalityLabelZh: Record<ModelModality, string> = {
                                  text: '文本',
                                  image: '图片',
                                  video: '视频',
                                  audio: '音频',
                                };
                                pushToast(
                                  isZh
                                    ? `已设 ${m.name} 为默认${modalityLabelZh[m.modality]}模型`
                                    : `Set ${m.name} as default ${m.modality} model`,
                                  'success',
                                );
                              }
                            }}
                          >
                            {isDefault ? (
                              <>
                                <RiCheckLine size={12} aria-hidden="true" />
                                <span>{isZh ? '默认' : 'Default'}</span>
                              </>
                            ) : (
                              <span>{isZh ? '设为默认' : 'Use model'}</span>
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
                      ? isZh
                        ? '登录后点击「同步模型」即可加载 OpenDesign 全套多模态模型。'
                        : 'Sign in and click Sync models to load the OpenDesign catalog.'
                      : modelsStatus === 'loading' && (!result || (result.ok && !result.preview))
                        ? isZh
                          ? '正在后台同步模型列表...'
                          : 'Syncing model catalog in the background...'
                        : isZh
                          ? '当前筛选条件下暂无模型。填写 API Key 并点击「同步模型」以拉取列表。'
                          : 'No models match this filter. Save an API key and click Sync models to fetch available models.'}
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
