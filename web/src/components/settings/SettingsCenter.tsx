import { useMemo, useState, useSyncExternalStore } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  Boxes,
  Check,
  Copy,
  Cpu,
  CreditCard,
  Download,
  HelpCircle,
  Info,
  Layers,
  LogIn,
  LogOut,
  Monitor,
  Palette,
  Plug,
  RefreshCw,
  Search,
  Shield,
  SlidersHorizontal,
  User,
} from 'lucide-react';
import { Alert } from 'open-design-ui/alert';
import { Avatar } from 'open-design-ui/avatar';
import { Badge } from 'open-design-ui/badge';
import { Button, buttonClasses, buttonSizes } from 'open-design-ui/button';
import { DarkMode } from 'open-design-ui/dark-mode';
import { Menu } from 'open-design-ui/menu';
import { Tabs, TabsList, TabsTrigger } from 'open-design-ui/tabs';
import { isModelAvailable } from '@shared/model-capabilities';
import type { AspectRatio, ModelModality } from '@shared/types';
import { api } from '../../api/client';
import { useAppStore, type SettingsSection, type ThemeMode } from '../../store/useAppStore';
import {
  getTrackingRuntimeStatus,
  subscribeTrackingStatus,
} from '../../tracking/tracert';
import type { CanvasInputMode, CanvasScrollbarMode } from '../../utils/canvasInput';
import {
  formatPlanTierLabel,
  formatUsd,
  formatWorkspaceOptionLabel,
  formatWorkspaceScope,
} from '../../utils/accountBilling';
import { AttributedOutboundLink } from '../common/AttributedOutboundLink';
import { SelectDropdown } from '../common/SelectDropdown';
import { UsageView } from '../home/UsageView';
import { LocalAgentsSection } from './LocalAgentsSection';
import { LocalH3Card } from './LocalH3Card';
import { ModelProvidersSection } from './ModelProvidersSection';
import { isLocale, SUPPORTED_LOCALES, tx } from '@/i18n/runtime';
import './settings-center.css';

interface NavItemDef {
  id: SettingsSection;
  labelZh: string;
  labelEn: string;
  keywords: string;
  testId?: string;
  icon: typeof User;
}

interface NavGroupDef {
  id: string;
  titleZh: string;
  titleEn: string;
  items: NavItemDef[];
}

const NAV_GROUPS: NavGroupDef[] = [
  {
    id: 'personal',
    titleZh: '个人',
    titleEn: 'Personal',
    items: [
      { id: 'account', labelZh: '账号', labelEn: 'Account', keywords: 'account login opendesign oauth profile 账号 登录', icon: User },
      { id: 'usage', labelZh: '订阅与用量', labelEn: 'Subscription & usage', keywords: 'billing plan credits usage cost 订阅 用量 积分', icon: CreditCard },
    ],
  },
  {
    id: 'models-connections',
    titleZh: '模型与连接',
    titleEn: 'Models & connections',
    items: [
      {
        id: 'providers',
        labelZh: '模型供应商',
        labelEn: 'Model providers',
        keywords: 'providers models atlascloud fal wavespeed openai byok api key 供应商 模型',
        testId: 'settings-nav-models',
        icon: Boxes,
      },
      {
        id: 'local-h3',
        labelZh: '本地视频 H3',
        labelEn: 'Local MiniMax H3',
        keywords: 'local h3 minimax video freevideo comfyui sglang h3c gpu 本地 视频 免费',
        testId: 'settings-nav-local-h3',
        icon: Cpu,
      },
      {
        id: 'defaults',
        labelZh: '默认 Agent 与模型',
        labelEn: 'Default Agent & models',
        keywords: 'default agent model text image video audio 默认',
        testId: 'settings-nav-defaults',
        icon: Layers,
      },
      {
        id: 'local',
        labelZh: '本机 Agent',
        labelEn: 'Local Agents',
        keywords: 'local agents opendesign go codex claude antigravity agy opencode hermes cursor gemini 本地 本机',
        testId: 'settings-nav-agents',
        icon: Monitor,
      },
      {
        id: 'mcp',
        labelZh: 'MCP · 连接 Agent',
        labelEn: 'MCP · Connect Agent',
        keywords: 'mcp server stdio http tools connect 插件 连接',
        testId: 'settings-nav-mcp',
        icon: Plug,
      },
    ],
  },
  {
    id: 'preferences',
    titleZh: '偏好设置',
    titleEn: 'Preferences',
    items: [
      { id: 'general', labelZh: '通用', labelEn: 'General', keywords: 'language locale canvas shortcuts followups 通用 语言 画布 快捷键', icon: SlidersHorizontal },
      { id: 'appearance', labelZh: '外观', labelEn: 'Appearance', keywords: 'theme dark light system appearance 外观 主题 深色 浅色', icon: Palette },
      { id: 'privacy', labelZh: '隐私与数据', labelEn: 'Privacy & data', keywords: 'privacy telemetry diagnostics zip ffmpeg local folder 隐私 数据 诊断', icon: Shield },
    ],
  },
  {
    id: 'resources',
    titleZh: '资源',
    titleEn: 'Resources',
    items: [
      { id: 'help', labelZh: '帮助', labelEn: 'Help', keywords: 'help docs feedback support discord 帮助 反馈', icon: HelpCircle },
      { id: 'about', labelZh: '关于 OpenTV', labelEn: 'About OpenTV', keywords: 'about version open source license 关于 版本', icon: Info },
    ],
  },
];

export function SettingsCenter() {
  const locale = useAppStore((s) => s.locale);
  const pendingLocale = useAppStore((s) => s.pendingLocale);
  const isZh = locale === 'zh-CN';
  const theme = useAppStore((s) => s.theme);
  const section = useAppStore((s) => s.settingsSection);
  const setSettingsSection = useAppStore((s) => s.setSettingsSection);
  const closeSettings = useAppStore((s) => s.closeSettings);

  const setTheme = useAppStore((s) => s.setTheme);
  const setLocale = useAppStore((s) => s.setLocale);
  const health = useAppStore((s) => s.health);
  const accountStatus = useAppStore((s) => s.accountStatus);
  const localAgents = useAppStore((s) => s.localAgents);
  const models = useAppStore((s) => s.models);
  const mcpConfig = useAppStore((s) => s.mcpConfig);
  const userSettings = useAppStore((s) => s.userSettings);

  const defaultAspectRatio = useAppStore((s) => s.defaultAspectRatio);
  const defaultResolution = useAppStore((s) => s.defaultResolution);
  const canvasInputMode = useAppStore((s) => s.canvasInputMode);
  const canvasScrollbarMode = useAppStore((s) => s.canvasScrollbarMode);

  const setCanvasInputMode = useAppStore((s) => s.setCanvasInputMode);
  const setCanvasScrollbarMode = useAppStore((s) => s.setCanvasScrollbarMode);
  const refreshAccount = useAppStore((s) => s.refreshAccount);
  const selectOpenDesignWorkspace = useAppStore((s) => s.selectOpenDesignWorkspace);
  const loginOpenDesign = useAppStore((s) => s.loginOpenDesign);
  const logoutOpenDesign = useAppStore((s) => s.logoutOpenDesign);
  const updateUserSettings = useAppStore((s) => s.updateUserSettings);
  const setDefaultModel = useAppStore((s) => s.setDefaultModel);
  const setDefaultAgent = useAppStore((s) => s.setDefaultAgent);
  const openModal = useAppStore((s) => s.openModal);
  const pushToast = useAppStore((s) => s.pushToast);

  const [navSearch, setNavSearch] = useState('');
  const [accountBusy, setAccountBusy] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [activeMcpClient, setActiveMcpClient] = useState<string>('claude');
  const trackingStatus = useSyncExternalStore(
    subscribeTrackingStatus,
    getTrackingRuntimeStatus,
    getTrackingRuntimeStatus,
  );

  const filteredGroups = useMemo(() => {
    const q = navSearch.trim().toLowerCase();
    // Locale-aware casing for the localized label (e.g. Turkish dotted/dotless i).
    const qLocal = navSearch.trim().toLocaleLowerCase(locale);
    if (!q) return NAV_GROUPS;
    return NAV_GROUPS.map((g) => ({
      ...g,
      items: g.items.filter(
        (item) =>
          item.labelEn.toLowerCase().includes(q) ||
          item.labelZh.toLowerCase().includes(q) ||
          tx(item.labelZh, item.labelEn).toLocaleLowerCase(locale).includes(qLocal) ||
          item.keywords.toLowerCase().includes(q),
      ),
    })).filter((g) => g.items.length > 0);
  }, [navSearch, locale]);

  const copyText = (text: string, id: string) => {
    void navigator.clipboard?.writeText(text);
    setCopiedId(id);
    pushToast(tx('已复制到剪贴板', 'Copied to clipboard'), 'success');
    window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
  };

  const modelsByModality = useMemo(() => {
    const map: Record<ModelModality, typeof models> = {
      text: [],
      image: [],
      video: [],
      audio: [],
    };
    for (const m of models) {
      if (m.modality in map) {
        map[m.modality].push(m);
      }
    }
    return map;
  }, [models]);

  const handleAccountLogin = async () => {
    setAccountBusy(true);
    try {
      await loginOpenDesign({ hookId: 'settings_account_signin' });
      pushToast(tx('已启动 OpenDesign 登录', 'Started OpenDesign sign-in'), 'info');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Login failed', 'error');
    } finally {
      setAccountBusy(false);
    }
  };

  const renderMainContent = () => {
    if (section === 'providers') {
      return <ModelProvidersSection />;
    }
    if (section === 'local-h3') {
      return (
        <div className="otv-sc-page">
          <div className="otv-sc-page-inner">
            <div className="otv-sc-page-header">
              <h1 className="otv-sc-page-title">
                {tx('本地视频 · MiniMax H3', 'Local Video · MiniMax H3')}
              </h1>
              <p className="otv-sc-page-desc">
                {tx('零 API 费用在本机 GPU / Apple Silicon 上运行 MiniMax H3（FreeVideo / ComfyUI / SGLang / h3.c），支持硬件自动体检与一键脚本启动。', 'Run MiniMax H3 locally at $0/s on NVIDIA GPU or Apple Silicon via FreeVideo, ComfyUI, SGLang, or h3.c with automatic hardware checks and one-click scripts.')}
              </p>
            </div>
            <LocalH3Card />
          </div>
        </div>
      );
    }
    if (section === 'local') {
      return <LocalAgentsSection />;
    }

    if (section === 'account') {
      const accountAvatarInitial = accountStatus?.signedIn
        ? (accountStatus.displayName || accountStatus.email || 'O').slice(0, 1).toUpperCase()
        : 'L';
      const scope = formatWorkspaceScope(accountStatus, isZh);
      const planLabel = formatPlanTierLabel(accountStatus?.plan ?? accountStatus?.billing?.planTier, isZh);
      const billing = accountStatus?.billing;
      const workspaces = accountStatus?.workspaces ?? [];
      const activeWorkspaceId =
        accountStatus?.workspaceId ??
        accountStatus?.activeWorkspace?.workspaceId ??
        workspaces[0]?.workspaceId ??
        '';

      return (
        <div className="otv-sc-page">
          <div className="otv-sc-page-inner">
            <div className="otv-sc-page-header">
              <h1 className="otv-sc-page-title">{tx('账号', 'Account')}</h1>
              <p className="otv-sc-page-desc">
                {tx('登录 OpenDesign 账号后，可一键使用所有内置 Agent 与多模态模型，并同步个人或团队工作区余额；不登录也可完全使用本地 BYOK 供应商。', 'Sign in with OpenDesign to unlock cloud Agents, multimodal models, and personal or team workspace balances, or stay local with your own API keys.')}
              </p>
            </div>

            <div className="otv-sc-card">
              <div className="otv-sc-row">
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-12)', minWidth: 0, flex: '1 1 auto' }}>
                  <Avatar
                    size="md"
                    variant={accountStatus?.signedIn ? 'accent' : 'neutral'}
                    fallback={accountAvatarInitial}
                    alt={accountStatus?.displayName || accountStatus?.email || 'OpenTV'}
                  />
                  <div className="otv-sc-row-info">
                    <div className="otv-sc-detail-title-row">
                      <span className="otv-sc-row-label">
                        {accountStatus?.signedIn
                          ? accountStatus.displayName || accountStatus.email || 'OpenDesign User'
                          : tx('未登录 OpenDesign', 'Not signed in')}
                      </span>
                      <span
                        className={
                          accountStatus?.signedIn
                            ? 'otv-sc-pill otv-sc-pill--success'
                            : 'otv-sc-pill'
                        }
                      >
                        {accountStatus?.signedIn
                          ? tx('已连接', 'Connected')
                          : tx('本地 BYOK 模式', 'Local BYOK')}
                      </span>
                      {planLabel && <span className="otv-sc-pill">{planLabel}</span>}
                    </div>
                    <div className="otv-sc-row-desc">
                      {accountStatus?.signedIn
                        ? [
                            accountStatus.email,
                            accountStatus.connectorVersion
                              ? `vela CLI ${accountStatus.connectorVersion}`
                              : undefined,
                          ]
                            .filter(Boolean)
                            .join(' · ')
                        : tx('使用 OpenDesign 浏览器授权（无需手动复制 API Key）', 'Authorize in your browser via OpenDesign OAuth without managing API keys.')}
                    </div>
                  </div>
                </div>

                <div className="otv-sc-row-actions">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    loading={accountBusy}
                    data-testid="account-refresh-btn"
                    icon={accountBusy ? undefined : <RefreshCw size={13} aria-hidden="true" />}
                    onClick={async () => {
                      setAccountBusy(true);
                      const updated = await refreshAccount(true);
                      setAccountBusy(false);
                      if (updated?.signedIn) {
                        const nextScope = formatWorkspaceScope(updated, isZh);
                        const balText = updated.billing
                          ? ` · ${formatUsd(updated.billing.balanceUsd)}`
                          : '';
                        pushToast(
                          tx('已同步：{0}{1}', 'Synced: {0}{1}', [nextScope.displayName, balText]),
                          'success',
                        );
                      }
                    }}
                  >
                    <span>{tx('刷新', 'Refresh')}</span>
                  </Button>
                  {accountStatus?.signedIn ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={accountBusy}
                      icon={<LogOut size={13} aria-hidden="true" />}
                      onClick={() => void logoutOpenDesign()}
                    >
                      <span>{tx('退出登录', 'Sign out')}</span>
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      loading={accountBusy}
                      data-testid="opendesign-login"
                      icon={accountBusy ? undefined : <LogIn size={13} aria-hidden="true" />}
                      onClick={() => void handleAccountLogin()}
                    >
                      <span>{tx('登录 OpenDesign', 'Sign in')}</span>
                    </Button>
                  )}
                </div>
              </div>

              {accountStatus?.signedIn && (
                <div className="otv-sc-row" data-testid="account-workspace-row">
                  <div className="otv-sc-row-info">
                    <div className="otv-sc-detail-title-row">
                      <span className="otv-sc-row-label">
                        {tx('计费工作区', 'Billing workspace')}
                      </span>
                      <span
                        className={scope.isTeam ? 'otv-sc-pill otv-sc-pill--accent' : 'otv-sc-pill'}
                        data-testid="account-workspace-badge"
                      >
                        {scope.isTeam
                          ? tx('团队 · {0}', 'Team · {0}', [scope.displayName])
                          : scope.kindLabel}
                      </span>
                    </div>
                    <div className="otv-sc-row-desc">
                      {scope.isTeam
                        ? tx('当前所有 OpenDesign 生成与模型权限均归属团队工作区「{0}」，独立于个人空间余额。', 'OpenDesign generations and model access are billed to team workspace “{0}”, separate from personal balance.', [scope.displayName])
                        : workspaces.some((w) => w.workspaceType === 'team')
                          ? tx('当前使用个人空间余额；若已在 OpenDesign 网页端切换到团队工作区，可在此直接选择并同步余额与模型。', 'Currently using your personal workspace. Switch to any team workspace here to sync its balance and models.')
                          : tx('当前使用个人空间余额；如新加入团队工作区，可点击上方「刷新」同步列表。', 'Currently using your personal workspace. Click Refresh after joining a team workspace.')}
                    </div>
                  </div>
                  <div className="otv-sc-row-actions">
                    {workspaces.length > 0 ? (
                      <SelectDropdown
                        size="lg"
                        placement="bottom-end"
                        disabled={accountBusy}
                        style={{ minWidth: 210, maxWidth: 270 }}
                        value={activeWorkspaceId}
                        testId="account-workspace-select"
                        ariaLabel={tx('切换计费工作区', 'Switch billing workspace')}
                        onValueChange={async (nextWorkspaceId) => {
                          if (!nextWorkspaceId || nextWorkspaceId === activeWorkspaceId) return;
                          setAccountBusy(true);
                          const updated = await selectOpenDesignWorkspace(nextWorkspaceId);
                          setAccountBusy(false);
                          if (updated) {
                            const nextScope = formatWorkspaceScope(updated, isZh);
                            const balText = updated.billing
                              ? ` (${formatUsd(updated.billing.balanceUsd)})`
                              : '';
                            pushToast(
                              tx('已切换至{0}「{1}」{2}', 'Switched to {0}: {1}{2}', [nextScope.kindLabel, nextScope.displayName, balText]),
                              'success',
                            );
                          }
                        }}
                        options={workspaces.map((ws) => ({
                          value: ws.workspaceId,
                          label: formatWorkspaceOptionLabel(ws, isZh),
                        }))}
                      />
                    ) : (
                      <span className="otv-sc-pill">{scope.displayName}</span>
                    )}
                  </div>
                </div>
              )}

              {accountStatus?.signedIn && (
                <div className="otv-sc-row" data-testid="account-balance-row">
                  <div className="otv-sc-row-info">
                    <div className="otv-sc-detail-title-row">
                      <span className="otv-sc-row-label">
                        {tx('云端可用余额', 'Cloud available balance')}
                      </span>
                      <span className="otv-sc-pill">
                        {scope.isTeam
                          ? tx('{0} 余额', '{0} wallet', [scope.displayName])
                          : tx('个人空间余额', 'Personal wallet')}
                      </span>
                    </div>
                    <div className="otv-sc-row-desc">
                      {billing ? (
                        [
                          billing.subscriptionCreditsUsd !== undefined
                            ? tx('套餐额度 {0}', 'Subscription {0}', [formatUsd(billing.subscriptionCreditsUsd)])
                            : undefined,
                          billing.rechargeCreditsUsd !== undefined
                            ? tx('非订阅/充值额度 {0}', 'Non-subscription {0}', [formatUsd(billing.rechargeCreditsUsd)])
                            : undefined,
                          billing.planStatus
                            ? tx('状态：{0}', 'Status: {0}', [billing.planStatus])
                            : undefined,
                          tx('与画布本地项目估算花费独立统计', 'Separate from local project estimates'),
                        ]
                          .filter(Boolean)
                          .join(' · ')
                      ) : accountStatus.billingSyncWarning ? (
                        tx('暂时无法同步云端余额，请检查网络后点击「刷新」重试', 'Could not sync cloud balance. Check connectivity and click Refresh.')
                      ) : (
                        tx('点击上方「刷新」同步当前工作区云端余额与套餐信息', 'Click Refresh above to sync live workspace balance and plan.')
                      )}
                    </div>
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'flex-end',
                      gap: 'var(--od-space-2)',
                      flexShrink: 0,
                    }}
                  >
                    <span
                      data-testid="account-cloud-balance"
                      style={{
                        fontSize: 'var(--od-text-section)',
                        fontWeight: 600,
                        fontVariantNumeric: 'tabular-nums',
                        color: 'var(--otv-text-1)',
                      }}
                    >
                      {billing ? formatUsd(billing.balanceUsd) : '—'}
                    </span>
                    <span className="otv-sc-row-desc">
                      {scope.isTeam
                        ? tx('团队 · {0}', 'Team · {0}', [scope.displayName])
                        : tx('OpenDesign 云端余额', 'OpenDesign cloud balance')}
                    </span>
                  </div>
                </div>
              )}

              <div className="otv-sc-row">
                <div className="otv-sc-row-info">
                  <div className="otv-sc-row-label">
                    {tx('OpenDesign Go 控制台', 'OpenDesign Go Console')}
                  </div>
                  <div className="otv-sc-row-desc">
                    {tx('前往官网查看账号额度、云端积分与会员套餐方案', 'Open OpenDesign Go to view account quotas, cloud credits, and subscription plans.')}
                  </div>
                </div>
                <AttributedOutboundLink
                  targetKind={accountStatus?.signedIn ? 'billing_plan' : 'go'}
                  hookId="settings_account_console"
                  area="settings_account"
                  element={accountStatus?.signedIn ? 'open_console' : 'open_go'}
                  variant="secondary"
                  size="sm"
                  testId="settings-opendesign-go-link"
                  icon={<ArrowUpRight size={13} aria-hidden="true" />}
                >
                  <span>
                    {accountStatus?.signedIn
                      ? tx('管理套餐与积分', 'Manage billing')
                      : tx('访问 OpenDesign Go', 'Open OpenDesign Go')}
                  </span>
                </AttributedOutboundLink>
              </div>

              <div className="otv-sc-row">
                <div className="otv-sc-row-info">
                  <div className="otv-sc-row-label">{tx('模型供应商', 'Model providers')}</div>
                  <div className="otv-sc-row-desc">
                    {tx('查看官方账号模型或配置 AtlasCloud / fal.ai / OpenRouter 等自定义供应商', 'Manage OpenDesign cloud models alongside your own AtlasCloud, fal.ai, and OpenRouter keys.')}
                  </div>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setSettingsSection('providers')}
                >
                  <span>{tx('前往配置', 'Open providers')}</span>
                </Button>
              </div>
            </div>
          </div>
        </div>
      );
    }

    if (section === 'usage') {
      const scope = formatWorkspaceScope(accountStatus, isZh);
      const planLabel = formatPlanTierLabel(accountStatus?.plan ?? accountStatus?.billing?.planTier, isZh);
      const usageHeadline = accountStatus?.signedIn
        ? `${planLabel ? `OpenDesign ${planLabel}` : 'OpenDesign Cloud'} · ${scope.displayName}`
        : tx('OpenTV 开源社区版', 'OpenTV Open Source');
      const usageSubdesc = accountStatus?.signedIn
        ? accountStatus.billing
          ? tx('当前计费工作区：{0}「{1}」· 云端可用余额 {2}（下方本地项目估算花费独立统计）。', 'Active billing scope: {0} “{1}” · Cloud balance {2} (tracked separately from local project estimates below).', [scope.kindLabel, scope.displayName, formatUsd(accountStatus.billing.balanceUsd)])
          : tx('已连接 {0}（{1}），点击下方刷新同步最新云端余额。', 'Connected as {0} ({1}). Refresh below to sync cloud balance.', [accountStatus.email ?? 'OpenDesign', scope.kindLabel])
        : tx('本地无限画布、MCP 与 BYOK 永久免费；升级 OpenDesign 会员可享 365 天无限额度与高速队列。', 'Local canvas, MCP, and BYOK are free forever. Upgrade to OpenDesign for unlimited flagship quotas.');

      return (
        <div className="otv-sc-page">
          <div className="otv-sc-page-inner otv-sc-page-inner--wide">
            <div className="otv-sc-page-header">
              <h1 className="otv-sc-page-title">
                {tx('订阅与用量', 'Subscription & usage')}
              </h1>
              <p className="otv-sc-page-desc">
                {tx('查看 OpenDesign 云端工作区余额与本地项目估算花费，对比 1/10 成本模型与 Seedance 2.5 的费用。', 'Inspect OpenDesign cloud workspace balance alongside estimated local spend and 1/10th-cost model savings.')}
              </p>
            </div>

            <div className="otv-sc-card">
              <div className="otv-sc-row">
                <div className="otv-sc-row-info">
                  <div className="otv-sc-row-label" data-testid="settings-usage-plan-label">
                    {usageHeadline}
                  </div>
                  <div className="otv-sc-row-desc">{usageSubdesc}</div>
                </div>
                <div className="otv-sc-row-actions">
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => openModal('pricing', undefined, 'settings_usage_pricing')}
                  >
                    <span>{tx('查看会员方案', 'View plans')}</span>
                  </Button>
                  <AttributedOutboundLink
                    targetKind={accountStatus?.signedIn ? 'billing_plan' : 'pricing'}
                    hookId="settings_subscription_manage"
                    area="settings_usage"
                    element="manage_subscription"
                    variant="secondary"
                    size="sm"
                    testId="settings-subscription-plans-link"
                    icon={<ArrowUpRight size={13} aria-hidden="true" />}
                  >
                    <span>
                      {accountStatus?.signedIn
                        ? tx('升级 / 管理订阅', 'Manage subscription')
                        : tx('官网套餐详情', 'Official pricing')}
                    </span>
                  </AttributedOutboundLink>
                  {accountStatus?.signedIn && (
                    <AttributedOutboundLink
                      targetKind="billing_recharge"
                      hookId="settings_subscription_recharge"
                      area="settings_usage"
                      element="open_recharge"
                      variant="secondary"
                      size="sm"
                      testId="settings-subscription-recharge-link"
                      icon={<ArrowUpRight size={13} aria-hidden="true" />}
                    >
                      <span>{tx('充值积分', 'Top up credits')}</span>
                    </AttributedOutboundLink>
                  )}
                </div>
              </div>
            </div>

            <UsageView embedded />
          </div>
        </div>
      );
    }

    if (section === 'defaults') {
      const modalityRows: Array<{ id: ModelModality; titleZh: string; titleEn: string; descZh: string; descEn: string }> = [
        {
          id: 'text',
          titleZh: '文本与剧本模型',
          titleEn: 'Text & script model',
          descZh: '用于分镜策划、角色提取与内置导演 Agent 对话',
          descEn: 'Used for scriptwriting, shotlists, entity extraction, and the built-in Director Agent.',
        },
        {
          id: 'image',
          titleZh: '图片生成模型',
          titleEn: 'Image generation model',
          descZh: '用于角色三视图、场景参考与关键帧出图',
          descEn: 'Used for character sheets, scene references, and storyboard keyframes.',
        },
        {
          id: 'video',
          titleZh: '视频生成模型',
          titleEn: 'Video generation model',
          descZh: '用于图生视频、首尾帧镜头与短剧片段生成',
          descEn: 'Used for image-to-video shots, first/last frame transitions, and drama clips.',
        },
        {
          id: 'audio',
          titleZh: '配音与音乐模型',
          titleEn: 'Audio & voice model',
          descZh: '用于旁白配音、角色对话与背景配乐',
          descEn: 'Used for voiceovers, character dialogue, and background music.',
        },
      ];

      return (
        <div className="otv-sc-page">
          <div className="otv-sc-page-inner">
            <div className="otv-sc-page-header">
              <h1 className="otv-sc-page-title">
                {tx('默认 Agent 与模型', 'Default Agent & models')}
              </h1>
              <p className="otv-sc-page-desc">
                {tx('为各项能力选择默认供应商与模型。账号模型与本地 BYOK 密钥可以协同工作。', 'Choose a default Agent and model for each capability. Account models and BYOK keys work together.')}
              </p>
            </div>

            {/* Default Agent Card */}
            <div className="otv-sc-card">
              <div className="otv-sc-card-head">
                <div>
                  <h2 className="otv-sc-card-title">{tx('默认 Agent', 'Default Agent')}</h2>
                  <p className="otv-sc-card-sub">
                    {tx('新建项目与自然语言生成短剧时优先使用的导演 Agent', 'Preferred Agent when creating new projects or running natural-language drama builds.')}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setSettingsSection('local')}
                >
                  <span>{tx('管理 Agent', 'Manage Agents')}</span>
                </Button>
              </div>
              <div className="otv-sc-row">
                <div className="otv-sc-row-info">
                  <div className="otv-sc-row-label">{tx('当前默认 Agent', 'Active default Agent')}</div>
                  <div className="otv-sc-row-desc">
                    {tx('支持内置导演 Agent 以及本机已安装的 Antigravity / Codex / Claude Code 等', 'Choose the built-in Director or any installed local CLI Agent.')}
                  </div>
                </div>
                <SelectDropdown
                  size="sm"
                  placement="bottom-end"
                  style={{ minWidth: 200, maxWidth: 260 }}
                  value={
                    !userSettings.defaultAgent?.agentId ||
                    userSettings.defaultAgent.agentId === 'builtin' ||
                    userSettings.defaultAgent.agentId === 'native'
                      ? 'opentv-native'
                      : userSettings.defaultAgent.agentId
                  }
                  ariaLabel={tx('当前默认 Agent', 'Active default Agent')}
                  onValueChange={async (val) => {
                    await setDefaultAgent(val);
                    pushToast(tx('已更新默认 Agent', 'Default Agent updated'), 'success');
                  }}
                  options={[
                    {
                      value: 'opentv-native',
                      label: tx('OpenTV 内置导演 Agent', 'OpenTV Built-in Director'),
                    },
                    ...localAgents.map((a) => ({
                      value: a.id,
                      disabled: !a.installed,
                      label: `${a.label} ${a.installed ? (tx('（已安装）', '(Installed)')) : tx('（未安装）', '(Not installed)')}`,
                    })),
                  ]}
                />
              </div>
            </div>

            {/* Default Models Card */}
            <div className="otv-sc-card">
              <div className="otv-sc-card-head">
                <div>
                  <h2 className="otv-sc-card-title">{tx('默认多模态模型', 'Default multimodal models')}</h2>
                  <p className="otv-sc-card-sub">
                    {tx('新建节点时自动预选的默认模型，也可在单个节点上随时覆盖', 'Pre-selected on newly created nodes. You can still override per node at any time.')}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setSettingsSection('providers')}
                >
                  <span>{tx('浏览全部模型', 'Browse providers')}</span>
                </Button>
              </div>

              {modalityRows.map((row) => {
                const list = [...modelsByModality[row.id]].sort(
                  (a, b) => Number(!isModelAvailable(a)) - Number(!isModelAvailable(b)),
                );
                const availableList = list.filter(isModelAvailable);
                const savedVal = userSettings.defaultModels?.[row.id];
                const savedModel = savedVal ? list.find((m) => m.id === savedVal) : undefined;
                const savedUnavailable = Boolean(savedModel && !isModelAvailable(savedModel));
                const currentVal = savedUnavailable
                  ? ''
                  : savedVal || (availableList[0]?.id ?? '');
                return (
                  <div key={row.id} className="otv-sc-row">
                    <div className="otv-sc-row-info">
                      <div className="otv-sc-row-label">{tx(row.titleZh, row.titleEn)}</div>
                      <div className="otv-sc-row-desc">{tx(row.descZh, row.descEn)}</div>
                    </div>
                    <SelectDropdown
                      size="sm"
                      placement="bottom-end"
                      style={{ minWidth: 200, maxWidth: 260 }}
                      value={currentVal}
                      placeholder={
                        savedUnavailable
                          ? tx('当前默认不可用，请重新选择', 'Default unavailable — select one')
                          : tx('暂无可用模型', 'No available models')
                      }
                      testId={`default-model-${row.id}`}
                      ariaLabel={tx(row.titleZh, row.titleEn)}
                      onValueChange={async (val) => {
                        const saved = await setDefaultModel(row.id, val);
                        if (saved) {
                          pushToast(tx('默认模型已保存', 'Default model saved'), 'success');
                        }
                      }}
                      options={
                        list.length === 0
                          ? [{ value: currentVal, label: currentVal || '—', disabled: !currentVal }]
                          : list.map((m) => {
                              const available = isModelAvailable(m);
                              const unavailableTag = !available
                                ? (m.disabledReason ? tx(' · 不可用（{0}）', ' · Unavailable ({0})', [m.disabledReason]) : tx(' · 不可用', ' · Unavailable'))
                                : '';
                              return {
                                value: m.id,
                                disabled: !available,
                                label: `${m.displayName || m.name} (${m.providerId})${unavailableTag}`,
                              };
                            })
                      }
                    />
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      );
    }

    if (section === 'mcp') {
      const clients = mcpConfig?.clients ?? [];
      const selectedClient = clients.find((c) => c.id === activeMcpClient) ?? clients[0];
      const mcpToolCount = mcpConfig?.tools?.length;

      return (
        <div className="otv-sc-page">
          <div className="otv-sc-page-inner">
            <div className="otv-sc-page-header">
              <h1 className="otv-sc-page-title">
                {tx('MCP · 连接 Agent', 'MCP · Connect Agent')}
              </h1>
              <p className="otv-sc-page-desc">
                {tx('将 OpenTV 的 {1}Headless 项目、画布、资源与导出工具暴露给外部 Codex、Claude Code、Antigravity、Cursor、WorkBuddy 或 DeepSeek。', 'Connect Codex, Claude Code, Antigravity, Cursor, WorkBuddy, or DeepSeek to OpenTV’s {0}Headless MCP tools.', [mcpToolCount == null ? '' : `${mcpToolCount} `, mcpToolCount == null ? '' : `${mcpToolCount} 个 `])}
              </p>
            </div>

            <div className="otv-sc-card">
              <div className="otv-sc-row">
                <div className="otv-sc-row-info">
                  <div className="otv-sc-row-label">Streamable HTTP Endpoint</div>
                  <div className="otv-sc-row-desc" style={{ fontFamily: 'var(--otv-font-mono)' }}>
                    {mcpConfig?.endpoint ?? 'http://127.0.0.1:41730/mcp'}
                  </div>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  icon={copiedId === 'endpoint' ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                  onClick={() => copyText(mcpConfig?.endpoint ?? 'http://127.0.0.1:41730/mcp', 'endpoint')}
                >
                  <span>{tx('复制', 'Copy')}</span>
                </Button>
              </div>
              <div className="otv-sc-row">
                <div className="otv-sc-row-info">
                  <div className="otv-sc-row-label">Stdio Command</div>
                  <div className="otv-sc-row-desc" style={{ fontFamily: 'var(--otv-font-mono)' }}>
                    {mcpConfig?.stdioCommand ?? 'npm run mcp'}
                  </div>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  icon={copiedId === 'stdio' ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                  onClick={() => copyText(mcpConfig?.stdioCommand ?? 'npm run mcp', 'stdio')}
                >
                  <span>{tx('复制', 'Copy')}</span>
                </Button>
              </div>
            </div>

            {clients.length > 0 && (
              <div className="otv-sc-card">
                <div className="otv-sc-card-head">
                  <div>
                    <h2 className="otv-sc-card-title">{tx('客户端配置片段', 'Client configuration')}</h2>
                    <p className="otv-sc-card-sub">
                      {selectedClient?.pathHint || (tx('粘贴到对应 Agent 的 MCP 配置文件中', 'Paste into your Agent MCP config file.'))}
                    </p>
                  </div>
                  {selectedClient && (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      icon={copiedId === selectedClient.id ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                      onClick={() => copyText(selectedClient.configText, selectedClient.id)}
                    >
                      <span>{tx('复制配置', 'Copy snippet')}</span>
                    </Button>
                  )}
                </div>
                <div className="otv-sc-card-pad">
                  <Tabs
                    variant="pill"
                    size="sm"
                    value={selectedClient?.id ?? ''}
                    onValueChange={(value) => setActiveMcpClient(String(value))}
                    className="otv-od-tabs-wrap"
                    style={{ alignSelf: 'flex-start' }}
                  >
                    <TabsList aria-label={tx('MCP 客户端', 'MCP clients')}>
                      {clients.map((c) => (
                        <TabsTrigger key={c.id} value={c.id}>
                          {c.name}
                        </TabsTrigger>
                      ))}
                    </TabsList>
                  </Tabs>
                  {selectedClient && <pre className="otv-sc-code">{selectedClient.configText}</pre>}
                </div>
              </div>
            )}

            {mcpConfig?.tools && mcpConfig.tools.length > 0 && (
              <div className="otv-sc-card">
                <details>
                  <summary
                    className="otv-sc-row"
                    style={{ cursor: 'pointer', listStyle: 'none' }}
                  >
                    <div className="otv-sc-row-info">
                      <div className="otv-sc-row-label">
                        {tx('可用 MCP 工具（{0}）', 'Available MCP tools ({0})', [mcpConfig.tools.length])}
                      </div>
                      <div className="otv-sc-row-desc">
                        {tx('展开查看画布读写、节点连线、多模态生成与 FFmpeg 合成工具清单', 'Expand to inspect all canvas, workflow, multimodal, and FFmpeg tools.')}
                      </div>
                    </div>
                    <Badge count={mcpConfig.tools.length} variant="neutral" size="sm" />
                  </summary>
                  <div
                    className="otv-sc-card-pad"
                    style={{ borderTop: '1px solid var(--otv-border-subtle)', flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}
                  >
                    {mcpConfig.tools.map((t) => (
                      <span key={t.name} className="otv-sc-pill" style={{ fontFamily: 'var(--otv-font-mono)' }}>
                        {t.name}
                      </span>
                    ))}
                  </div>
                </details>
              </div>
            )}
          </div>
        </div>
      );
    }

    if (section === 'general') {
      return (
        <div className="otv-sc-page">
          <div className="otv-sc-page-inner">
            <div className="otv-sc-page-header">
              <h1 className="otv-sc-page-title">{tx('通用', 'General')}</h1>
            </div>

            {/* Language & Connect Agent */}
            <div className="otv-sc-card">
              <div className="otv-sc-row">
                <div className="otv-sc-row-info">
                  <div className="otv-sc-row-label">{tx('界面语言', 'Language')}</div>
                  <div className="otv-sc-row-desc">
                    {tx('工作区与设置界面的显示语言', 'Display language for the workspace.')}
                  </div>
                </div>
                <SelectDropdown
                  size="sm"
                  placement="bottom-end"
                  style={{ minWidth: 170 }}
                  value={pendingLocale ?? locale}
                  ariaLabel={tx('界面语言', 'Language')}
                  onValueChange={(val) => {
                    if (isLocale(val)) setLocale(val);
                  }}
                  options={SUPPORTED_LOCALES.map(({ value, label }) => ({ value, label }))}
                />
              </div>

              <div className="otv-sc-row">
                <div className="otv-sc-row-info">
                  <div className="otv-sc-row-label">{tx('连接 Agent', 'Connect Agent')}</div>
                  <div className="otv-sc-row-desc">
                    {tx('将你常用的本地编码或导演 Agent 连接到当前工作区', 'Connect your preferred local Agent to this workspace.')}
                  </div>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setSettingsSection('local')}
                >
                  <span>{tx('配置连接', 'Set up connection')}</span>
                </Button>
              </div>
            </div>

            {/* Follow-ups */}
            <div className="otv-sc-card">
              <div className="otv-sc-card-head otv-sc-card-head--borderless">
                <h2 className="otv-sc-card-title">{tx('追问行为', 'Follow-ups')}</h2>
              </div>
              <div className="otv-sc-row">
                <div className="otv-sc-row-info">
                  <div className="otv-sc-row-label">{tx('运行中发送新指令时', 'Follow-up behavior')}</div>
                  <div className="otv-sc-row-desc">
                    {tx('Agent 正在执行时，选择排队等待或即时转向当前任务。', 'Queue follow-ups while the Agent runs or steer the current run immediately.')}
                  </div>
                </div>
                <SelectDropdown
                  size="sm"
                  placement="bottom-end"
                  style={{ minWidth: 170 }}
                  value={userSettings.followUpBehavior ?? 'steer'}
                  ariaLabel={tx('运行中发送新指令时', 'Follow-up behavior')}
                  onValueChange={(val) =>
                    void updateUserSettings({ followUpBehavior: val as 'steer' | 'queue' })
                  }
                  options={[
                    { value: 'steer', label: tx('即时转向 (Steer)', 'Steer') },
                    { value: 'queue', label: tx('排队执行 (Queue)', 'Queue') },
                  ]}
                />
              </div>
            </div>

            {/* Auto-generate multimodal assets */}
            <div className="otv-sc-card">
              <div className="otv-sc-row">
                <div className="otv-sc-row-info">
                  <div className="otv-sc-row-label">
                    {tx('自动生成多模态素材', 'Auto-generate multimodal assets')}
                  </div>
                  <div className="otv-sc-row-desc">
                    {tx('在 Agent 编排任务中自动调用图片、视频与音频模型。关闭后每次生成前会先请求确认。', 'Automatically generate AI images, video, and audio in tasks. Turn off to confirm before each generation.')}
                  </div>
                </div>
                <Button
                  type="button"
                  variant="plain"
                  role="switch"
                  aria-checked={userSettings.autoGenerateMultimodal ?? true}
                  aria-label={tx('自动生成多模态素材', 'Auto-generate multimodal assets')}
                  className="otv-sc-switch"
                  onClick={() =>
                    void updateUserSettings({
                      autoGenerateMultimodal: !(userSettings.autoGenerateMultimodal ?? true),
                    })
                  }
                >
                  <span className="otv-sc-switch-thumb" />
                </Button>
              </div>
            </div>

            {/* Canvas defaults */}
            <div className="otv-sc-card">
              <div className="otv-sc-card-head otv-sc-card-head--borderless">
                <h2 className="otv-sc-card-title">{tx('画布默认参数', 'Canvas defaults')}</h2>
              </div>
              <div className="otv-sc-row">
                <div className="otv-sc-row-info">
                  <div className="otv-sc-row-label">{tx('默认画幅比例', 'Default aspect ratio')}</div>
                  <div className="otv-sc-row-desc">
                    {tx('新建短剧与漫剧项目时默认采用的画面比例', 'Aspect ratio applied to new drama and comic projects.')}
                  </div>
                </div>
                <SelectDropdown
                  size="sm"
                  placement="bottom-end"
                  style={{ minWidth: 170 }}
                  value={defaultAspectRatio}
                  ariaLabel={tx('默认画幅比例', 'Default aspect ratio')}
                  onValueChange={(val) =>
                    void updateUserSettings({ defaultAspectRatio: val as AspectRatio })
                  }
                  options={[
                    { value: '9:16', label: `9:16 (${tx('竖屏短剧', 'Vertical Drama')})` },
                    { value: '16:9', label: `16:9 (${tx('横屏电影', 'Widescreen')})` },
                    { value: '1:1', label: `1:1 (${tx('方形', 'Square')})` },
                    { value: '4:3', label: '4:3' },
                    { value: '3:4', label: '3:4' },
                  ]}
                />
              </div>
              <div className="otv-sc-row">
                <div className="otv-sc-row-info">
                  <div className="otv-sc-row-label">{tx('默认分辨率', 'Default resolution')}</div>
                </div>
                <SelectDropdown
                  size="sm"
                  placement="bottom-end"
                  style={{ minWidth: 170 }}
                  value={defaultResolution}
                  ariaLabel={tx('默认分辨率', 'Default resolution')}
                  onValueChange={(val) =>
                    void updateUserSettings({ defaultResolution: val as '720p' | '1080p' })
                  }
                  options={[
                    { value: '720p', label: `720p (${tx('极速预览', 'Fast')})` },
                    { value: '1080p', label: `1080p (${tx('高清成片', 'Full HD')})` },
                  ]}
                />
              </div>
              <div className="otv-sc-row">
                <div className="otv-sc-row-info">
                  <div className="otv-sc-row-label">{tx('画布交互设备', 'Canvas input device')}</div>
                </div>
                <SelectDropdown
                  size="sm"
                  placement="bottom-end"
                  style={{ minWidth: 170 }}
                  value={canvasInputMode}
                  ariaLabel={tx('画布交互设备', 'Canvas input device')}
                  testId="canvas-input-mode-select"
                  onValueChange={(val) => setCanvasInputMode(val as CanvasInputMode)}
                  options={[
                    { value: 'auto', label: tx('自动识别', 'Auto') },
                    { value: 'trackpad', label: tx('触控板优先', 'Trackpad') },
                    { value: 'mouse', label: tx('鼠标滚轮缩放', 'Mouse') },
                  ]}
                />
              </div>
              <div className="otv-sc-row">
                <div className="otv-sc-row-info">
                  <div className="otv-sc-row-label">{tx('画布滚动条', 'Canvas scrollbars')}</div>
                </div>
                <SelectDropdown
                  size="sm"
                  placement="bottom-end"
                  style={{ minWidth: 170 }}
                  value={canvasScrollbarMode}
                  ariaLabel={tx('画布滚动条', 'Canvas scrollbars')}
                  testId="canvas-scrollbar-mode-select"
                  onValueChange={(val) => setCanvasScrollbarMode(val as CanvasScrollbarMode)}
                  options={[
                    { value: 'auto', label: tx('平移时显示', 'Show while panning') },
                    { value: 'always', label: tx('始终显示', 'Always show') },
                    { value: 'hidden', label: tx('隐藏', 'Hidden') },
                  ]}
                />
              </div>
            </div>

            {/* Keyboard shortcuts */}
            <div className="otv-sc-card">
              <div className="otv-sc-card-head otv-sc-card-head--borderless">
                <h2 className="otv-sc-card-title">{tx('快捷键', 'Keyboard shortcuts')}</h2>
              </div>
              <div className="otv-sc-row">
                <span className="otv-sc-row-label">{tx('打开设置', 'Open settings')}</span>
                <span className="otv-sc-kbd">⌘ / Ctrl + ,</span>
              </div>
              <div className="otv-sc-row">
                <span className="otv-sc-row-label">{tx('撤销 / 重做画布操作', 'Undo / Redo canvas')}</span>
                <span className="otv-sc-kbd">⌘ / Ctrl + Z</span>
              </div>
              <div className="otv-sc-row">
                <span className="otv-sc-row-label">{tx('关闭弹窗或返回工作区', 'Close dialog or go back')}</span>
                <span className="otv-sc-kbd">Esc</span>
              </div>
            </div>
          </div>
        </div>
      );
    }

    if (section === 'appearance') {
      const themeOptions: Array<{ id: ThemeMode; labelZh: string; labelEn: string }> = [
        { id: 'light', labelZh: '浅色', labelEn: 'Light' },
        { id: 'dark', labelZh: '深色', labelEn: 'Dark' },
        { id: 'system', labelZh: '跟随系统', labelEn: 'System' },
      ];

      return (
        <div className="otv-sc-page">
          <div className="otv-sc-page-inner">
            <div className="otv-sc-page-header">
              <h1 className="otv-sc-page-title">{tx('外观', 'Appearance')}</h1>
              <p className="otv-sc-page-desc">
                {tx('自定义 OpenTV 工作区的显示主题。', 'Customize how OpenTV looks on this device.')}
              </p>
            </div>

            <div className="otv-sc-card">
              <div className="otv-sc-card-head otv-sc-card-head--borderless">
                <div>
                  <h2 className="otv-sc-card-title">{tx('主题', 'Theme')}</h2>
                  <p className="otv-sc-card-sub">
                    {tx('选择界面配色风格，或自动跟随系统外观切换。', 'Choose how the workspace looks, or follow your system preference.')}
                  </p>
                </div>
                <DarkMode
                  size="sm"
                  showLabels
                  value={theme}
                  onValueChange={(mode) => setTheme(mode)}
                  aria-label={tx('外观模式', 'Appearance mode')}
                  labels={
                    { system: tx('跟随系统', 'System'), light: tx('浅色', 'Light'), dark: tx('深色', 'Dark') }
                  }
                />
              </div>

              <div className="otv-sc-theme-grid">
                {themeOptions.map((opt) => {
                  const active = theme === opt.id;
                  return (
                    <Button
                      key={opt.id}
                      type="button"
                      variant="plain"
                      className="otv-sc-theme-card"
                      data-active={active ? 'true' : 'false'}
                      data-testid={`settings-theme-${opt.id}`}
                      onClick={() => setTheme(opt.id)}
                    >
                      <div className="otv-sc-theme-preview">
                        {opt.id === 'system' ? (
                          <>
                            <div className="otv-sc-theme-preview-half otv-sc-theme-preview--light">
                              <div className="otv-sc-theme-bar" />
                              <div className="otv-sc-theme-block" />
                            </div>
                            <div className="otv-sc-theme-preview-half otv-sc-theme-preview--dark">
                              <div className="otv-sc-theme-bar" />
                              <div className="otv-sc-theme-block" />
                            </div>
                          </>
                        ) : (
                          <div
                            className={`otv-sc-theme-preview-half ${
                              opt.id === 'light'
                                ? 'otv-sc-theme-preview--light'
                                : 'otv-sc-theme-preview--dark'
                            }`}
                          >
                            <div className="otv-sc-theme-bar" />
                            <div className="otv-sc-theme-block" />
                          </div>
                        )}
                      </div>
                      <div className="otv-sc-theme-card-foot">
                        <span>{tx(opt.labelZh, opt.labelEn)}</span>
                        {active && <Check size={14} aria-hidden="true" />}
                      </div>
                    </Button>
                  );
                })}
              </div>
            </div>

            <div className="otv-sc-card">
              <div className="otv-sc-card-head otv-sc-card-head--borderless">
                <div>
                  <h2 className="otv-sc-card-title">{tx('无障碍与动效', 'Accessibility')}</h2>
                  <p className="otv-sc-card-sub">
                    {tx('OpenTV 自动遵循系统「减弱动态效果」与高对比度焦点设置。', 'OpenTV automatically respects your operating system reduced-motion and focus preferences.')}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      );
    }

    if (section === 'privacy') {
      const telemetryLocked = trackingStatus.locked || trackingStatus.dntBlocked;
      const telemetryChecked = !telemetryLocked && Boolean(userSettings.telemetryEnabled);
      return (
        <div className="otv-sc-page">
          <div className="otv-sc-page-inner">
            <div className="otv-sc-page-header">
              <h1 className="otv-sc-page-title">{tx('隐私与数据', 'Privacy & data')}</h1>
              <p className="otv-sc-page-desc">
                {tx('所有项目文件夹、画布 JSON 与生成素材默认保存在你的本地磁盘，密钥绝不会上传。', 'All project folders, canvas JSON files, and generated media stay on your local disk.')}
              </p>
            </div>

            <div className="otv-sc-card">
              <div className="otv-sc-row">
                <div className="otv-sc-row-info">
                  <div className="otv-sc-row-label">{tx('帮助改进 OpenTV', 'Help us improve')}</div>
                  <div className="otv-sc-row-desc">
                    {trackingStatus.locked
                      ? tx('已通过环境变量（OPENTV_TELEMETRY=0 或 DO_NOT_TRACK=1）强制关闭匿名统计。', 'Anonymous usage telemetry is disabled by environment policy (OPENTV_TELEMETRY=0 or DO_NOT_TRACK=1).')
                      : trackingStatus.dntBlocked
                        ? tx('检测到浏览器已开启 Do Not Track，匿名统计已自动暂停。', 'Browser Do Not Track is enabled, so anonymous telemetry is paused.')
                        : tx('分享匿名功能使用统计以帮助改进体验。你的项目、提示词、密钥和素材绝不会被发送。', 'Share anonymous feature usage to help improve OpenTV. Your projects, prompts, keys, and media are never sent.')}
                  </div>
                </div>
                <Button
                  type="button"
                  variant="plain"
                  role="switch"
                  aria-checked={telemetryChecked}
                  aria-label={tx('帮助改进 OpenTV', 'Help us improve')}
                  disabled={telemetryLocked}
                  data-testid="telemetry-toggle"
                  className="otv-sc-switch"
                  onClick={() => {
                    if (telemetryLocked) return;
                    void updateUserSettings({ telemetryEnabled: !userSettings.telemetryEnabled });
                  }}
                >
                  <span className="otv-sc-switch-thumb" />
                </Button>
              </div>
            </div>

            <div className="otv-sc-card">
              <div className="otv-sc-row">
                <div className="otv-sc-row-info">
                  <div className="otv-sc-row-label">{tx('导出诊断包', 'Diagnostic bundle')}</div>
                  <div className="otv-sc-row-desc">
                    {tx('下载脱敏后的系统状态、已配置供应商（不含密钥）与本地 Agent 报告，便于反馈问题。', 'Download a redacted ZIP containing health, Agent discovery, and job logs for bug reports. API keys are stripped.')}
                  </div>
                </div>
                <a
                  href={api.getDiagnosticsExportUrl()}
                  download="opentv-diagnostics.zip"
                  data-odui-component="button"
                  className={buttonClasses('secondary', buttonSizes.sm)}
                >
                  <Download size={13} aria-hidden="true" />
                  <span>{tx('导出诊断 ZIP', 'Export diagnostic ZIP')}</span>
                </a>
              </div>

              <div className="otv-sc-row">
                <div className="otv-sc-row-info">
                  <div className="otv-sc-row-label">{tx('本地项目目录', 'Local projects directory')}</div>
                  <div className="otv-sc-row-desc" style={{ fontFamily: 'var(--otv-font-mono)' }}>
                    {health?.projectsDir || '~/.opentv/projects'}
                  </div>
                </div>
              </div>
              {health && (
                <>
                  <div className="otv-sc-row">
                    <div className="otv-sc-row-info">
                      <div className="otv-sc-row-label">{tx('视频导出', 'Video export')}</div>
                    </div>
                    <span className={`otv-sc-pill otv-sc-pill--${health.ffmpegAvailable ? 'success' : 'warning'}`}>
                      <Cpu size={11} />
                      <span>{health.ffmpegAvailable
                        ? (tx('FFmpeg 已就绪', 'FFmpeg Ready'))
                        : (tx('缺少 FFmpeg', 'FFmpeg missing'))}</span>
                    </span>
                  </div>
                  {!health.ffmpegAvailable && (
                    <div className="otv-sc-card-pad" style={{ paddingTop: 0 }}>
                      <Alert
                        variant="warning"
                        className="w-full rounded-xl"
                        description={
                          tx('请安装 FFmpeg 并重启应用以启用成片合成；当前仍可正常创建和编辑画布项目。', 'Install FFmpeg and restart the app to enable MP4 stitching. You can still create and edit projects.')
                        }
                      />
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      );
    }

    if (section === 'help') {
      return (
        <div className="otv-sc-page">
          <div className="otv-sc-page-inner">
            <div className="otv-sc-page-header">
              <h1 className="otv-sc-page-title">{tx('帮助', 'Help')}</h1>
              <p className="otv-sc-page-desc">
                {tx('文档、问题排查与社区支持入口。', 'Documentation, troubleshooting, and community support.')}
              </p>
            </div>

            <div className="otv-sc-card">
              <a
                href="https://github.com/nexu-io/opentv#readme"
                target="_blank"
                rel="noreferrer"
                className="otv-sc-row"
                style={{ textDecoration: 'none', color: 'inherit' }}
              >
                <div className="otv-sc-row-info">
                  <div className="otv-sc-row-label">{tx('OpenTV 使用指南与案例', 'OpenTV Guide & Examples')}</div>
                  <div className="otv-sc-row-desc">
                    {tx('了解短剧/漫剧无限画布管线、1/10 成本模型选型与 MCP 接入方式', 'Learn infinite-canvas drama pipelines, 1/10th-cost model routing, and MCP setup.')}
                  </div>
                </div>
                <ArrowUpRight size={15} color="var(--otv-text-3)" />
              </a>

              <a
                href="https://github.com/nexu-io/opentv/issues"
                target="_blank"
                rel="noreferrer"
                className="otv-sc-row"
                style={{ textDecoration: 'none', color: 'inherit' }}
              >
                <div className="otv-sc-row-info">
                  <div className="otv-sc-row-label">{tx('提交 Issue / 反馈建议', 'Report an issue')}</div>
                  <div className="otv-sc-row-desc">
                    {tx('在 GitHub 上提交 Bug 报告或新模型适配需求', 'File a bug report or request new multimodal model integrations on GitHub.')}
                  </div>
                </div>
                <ArrowUpRight size={15} color="var(--otv-text-3)" />
              </a>

              <div className="otv-sc-row">
                <div className="otv-sc-row-info">
                  <div className="otv-sc-row-label">{tx('下载诊断日志', 'Export diagnostic ZIP')}</div>
                  <div className="otv-sc-row-desc">
                    {tx('提交问题时可附上脱敏后的诊断压缩包', 'Attach a redacted diagnostics archive when reporting an issue.')}
                  </div>
                </div>
                <a
                  href={api.getDiagnosticsExportUrl()}
                  download="opentv-diagnostics.zip"
                  data-odui-component="button"
                  className={buttonClasses('secondary', buttonSizes.sm)}
                >
                  <Download size={13} aria-hidden="true" />
                  <span>{tx('导出 ZIP', 'Export ZIP')}</span>
                </a>
              </div>
            </div>
          </div>
        </div>
      );
    }

    // About OpenTV
    return (
      <div className="otv-sc-page">
        <div className="otv-sc-page-inner">
          <div className="otv-sc-page-header">
            <h1 className="otv-sc-page-title">{tx('关于 OpenTV', 'About OpenTV')}</h1>
          </div>

          <div className="otv-sc-card">
            <div className="otv-sc-about-hero">
              <div className="otv-sc-about-logo" aria-label="OpenTV">
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="-16 -16 323 323"
                  width={34}
                  height={34}
                  style={{ display: 'block' }}
                >
                  <path
                    fillRule="evenodd"
                    clipRule="evenodd"
                    d="M145.5 0C225.857 0 291 65.1426 291 145.5C291 225.857 225.857 291 145.5 291H19.3581C8.64385 291 0.000681982 282.358 0.000616442 271.644C0.000417939 239.193 1.50624e-09 174.523 0 145.5C0 65.1426 65.1426 5.2069e-06 145.5 0ZM145.501 29.1004C81.2147 29.1004 29.1004 81.2147 29.1004 145.501C29.1005 209.786 81.2147 261.9 145.501 261.9C209.786 261.9 261.9 209.786 261.9 145.501C261.9 81.2147 209.786 29.1004 145.501 29.1004Z"
                    fill="currentColor"
                  />
                  <path
                    d="M116.4 92L199.6 139.5Q210 145.5 199.6 151.5L116.4 199Q106 205 106 193V98Q106 86 116.4 92Z"
                    fill="currentColor"
                  />
                </svg>
              </div>
              <h2 className="otv-sc-page-title" style={{ marginTop: 4 }}>OpenTV Studio</h2>
              <p className="otv-sc-page-desc">
                {tx('开源本地无限画布 AI 影视创作工作室 — Higgsfield & LibTV 开源替代', 'Open-source local infinite-canvas AI film & drama studio — Open-source alternative to Higgsfield & LibTV')}
              </p>
              <span className="otv-sc-pill">v{health?.version ?? '0.1.0'}</span>
            </div>
          </div>

          <div className="otv-sc-card">
            <div className="otv-sc-row">
              <span className="otv-sc-row-label">{tx('运行时环境', 'Runtime')}</span>
              <span className="otv-sc-row-desc" style={{ fontFamily: 'var(--otv-font-mono)' }}>
                Local Node + ReactFlow + FFmpeg + MCP
              </span>
            </div>
            <div className="otv-sc-row">
              <span className="otv-sc-row-label">{tx('开源协议', 'License')}</span>
              <span className="otv-sc-row-desc">Apache License 2.0</span>
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="otv-sc" data-testid="settings-modal">
      {/* Left Settings Navigation Rail */}
      <aside className="otv-sc-nav" aria-label={tx('设置导航', 'Settings navigation')}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          style={{ alignSelf: 'flex-start' }}
          icon={<ArrowLeft size={14} aria-hidden="true" />}
          data-testid="settings-go-back"
          aria-label={tx('返回', 'Go back')}
          onClick={closeSettings}
        >
          <span>{tx('返回', 'Go back')}</span>
        </Button>

        <div className="otv-sc-search-wrap">
          <Search size={13} />
          <input
            className="otv-sc-search-input"
            value={navSearch}
            onChange={(e) => setNavSearch(e.target.value)}
            placeholder={tx('搜索设置...', 'Search settings...')}
          />
        </div>

        <Menu
          mode="vertical"
          variant="subtle"
          size="md"
          value={section}
          onValueChange={(value) => setSettingsSection(value as SettingsSection)}
          aria-label={tx('设置分区', 'Settings sections')}
        >
          {filteredGroups.map((group) => (
            <Menu.Group key={group.id} label={tx(group.titleZh, group.titleEn)}>
              {group.items.map((item) => {
                const Icon = item.icon;
                return (
                  <Menu.Item
                    key={item.id}
                    value={item.id}
                    icon={<Icon size={14} aria-hidden="true" />}
                    data-testid={item.testId ?? `settings-nav-${item.id}`}
                  >
                    {tx(item.labelZh, item.labelEn)}
                  </Menu.Item>
                );
              })}
            </Menu.Group>
          ))}
        </Menu>
      </aside>

      {/* Main Content Area */}
      <main className="otv-sc-main">{renderMainContent()}</main>
    </div>
  );
}
