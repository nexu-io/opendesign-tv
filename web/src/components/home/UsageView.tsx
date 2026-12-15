import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Building2, ChevronRight, Crown, Gem, RefreshCw, Wallet } from 'lucide-react';
import { useNavigate } from 'react-router';
import { CURATED_MODELS } from '@shared/model-presets';
import { buildWorkspacePath } from '../../router/paths';
import { useAppStore, useI18n } from '../../store/useAppStore';
import { Button } from 'open-design-ui/button';
import { SelectDropdown } from '../common/SelectDropdown';
import {
  formatPlanTierLabel,
  formatUsd,
  formatWorkspaceOptionLabel,
  formatWorkspaceScope,
} from '../../utils/accountBilling';

import { tx } from '@/i18n/runtime';
const MODALITY_VIZ_COLORS = [
  'var(--otv-viz-1)',
  'var(--otv-viz-2)',
  'var(--otv-viz-3)',
  'var(--otv-viz-4)',
];

function formatModalityLabel(mod: string, isZh: boolean): string {
  switch (mod.toLowerCase()) {
    case 'video':
      return tx('视频生成', 'Video');
    case 'image':
      return tx('图片生成', 'Image');
    case 'audio':
      return tx('音频与配音', 'Audio');
    case 'text':
      return tx('剧本与对话', 'Text');
    default:
      return mod;
  }
}

function formatFriendlyModelName(modelId: string, lookup: Map<string, string>): string {
  const known = lookup.get(modelId);
  if (known) return known;
  const parts = modelId.split('/').filter(Boolean);
  const core = parts.length >= 2 ? parts[1] : parts[0] ?? modelId;
  return core
    .split(/[-_]+/)
    .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : ''))
    .join(' ');
}

function formatModelCategoryHint(modelId: string, isZh: boolean): string {
  const lower = modelId.toLowerCase();
  if (lower.includes('image-to-video')) return tx('图生视频', 'Image to Video');
  if (lower.includes('text-to-video')) return tx('文生视频', 'Text to Video');
  if (lower.includes('text-to-image')) return tx('文生图', 'Text to Image');
  if (lower.includes('tts') || lower.includes('speech')) return tx('语音配音', 'Voice');
  if (lower.includes('edit')) return tx('图像编辑', 'Image Edit');
  return tx('文本与编排', 'Text & Script');
}

export function UsageView({ embedded = false }: { embedded?: boolean }) {
  const t = useI18n();
  const navigate = useNavigate();
  const locale = useAppStore((s) => s.locale);
  const isZh = locale === 'zh-CN';
  const usageAnalytics = useAppStore((s) => s.usageAnalytics);
  const accountStatus = useAppStore((s) => s.accountStatus);
  const projects = useAppStore((s) => s.projects);
  const models = useAppStore((s) => s.models);
  const refreshUsageAnalytics = useAppStore((s) => s.refreshUsageAnalytics);
  const refreshAccount = useAppStore((s) => s.refreshAccount);
  const selectOpenDesignWorkspace = useAppStore((s) => s.selectOpenDesignWorkspace);
  const pushToast = useAppStore((s) => s.pushToast);
  const openModal = useAppStore((s) => s.openModal);
  const [cloudBusy, setCloudBusy] = useState(false);

  useEffect(() => {
    void refreshUsageAnalytics();
  }, [refreshUsageAnalytics]);

  const modelNameLookup = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of CURATED_MODELS) {
      map.set(m.id, m.displayName);
    }
    for (const m of models) {
      if (!map.has(m.id)) map.set(m.id, m.displayName);
    }
    return map;
  }, [models]);

  const summary = usageAnalytics ?? {
    totalCostUsd: projects.reduce((acc, p) => acc + (p.totalCostUsd ?? 0), 0),
    totalGenerations: 0,
    estimatedSeedanceBaselineUsd: 0,
    totalSavingsUsd: 0,
    savingsPercent: 0,
    byProject: projects.map((p) => ({
      projectId: p.id,
      projectName: p.name,
      costUsd: p.totalCostUsd ?? 0,
      generations: 0,
    })),
    byModality: {},
    byModel: [],
  };

  const modalityEntries = Object.entries(summary.byModality).sort(
    (a, b) => b[1].costUsd - a[1].costUsd,
  );
  const modalityTotalCost = modalityEntries.reduce((acc, [, s]) => acc + s.costUsd, 0);

  const sortedProjects = [...summary.byProject].sort((a, b) => b.costUsd - a.costUsd);
  const maxProjectCost = sortedProjects.reduce((m, r) => Math.max(m, r.costUsd), 0);

  const topModels = summary.byModel.slice(0, 10);
  const maxModelCost = topModels.reduce((m, r) => Math.max(m, r.costUsd), 0);

  const scope = formatWorkspaceScope(accountStatus, isZh);
  const planLabel = formatPlanTierLabel(accountStatus?.plan ?? accountStatus?.billing?.planTier, isZh);
  const billing = accountStatus?.billing;
  const workspaces = accountStatus?.workspaces ?? [];
  const activeWorkspaceId =
    accountStatus?.workspaceId ??
    accountStatus?.activeWorkspace?.workspaceId ??
    workspaces[0]?.workspaceId ??
    '';

  const tierLabel = accountStatus?.signedIn
    ? `${planLabel ? `OpenDesign ${planLabel}` : 'OpenDesign Cloud'} · ${scope.shortBadge}`
    : tx('开源本地版', 'Local Studio');

  const handleRefreshAll = async () => {
    setCloudBusy(true);
    await Promise.all([
      refreshUsageAnalytics(),
      accountStatus?.signedIn ? refreshAccount(true) : Promise.resolve(null),
    ]);
    setCloudBusy(false);
  };

  return (
    <div className="otv-usage-root" data-testid="usage-view">
      {!embedded && (
        <div className="otv-page-header">
          <div>
            <h1 className="otv-page-title">{t.usage.title}</h1>
            <p className="otv-page-subtitle">{t.usage.subtitle}</p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-8)' }}>
            <Button variant="plain"
              type="button"
              className="otv-btn otv-btn-gold"
              onClick={() => openModal('pricing')}
            >
              <Gem size={13} />
              <span>{t.app.memberCenter}</span>
            </Button>
            <Button variant="plain"
              type="button"
              className="otv-btn"
              disabled={cloudBusy}
              onClick={() => void handleRefreshAll()}
            >
              <RefreshCw size={13} />
              <span>{t.app.refresh}</span>
            </Button>
          </div>
        </div>
      )}

      {/* OpenDesign Cloud Workspace & Live Balance (Separate from Local Project Estimates) */}
      {accountStatus?.signedIn && (
        <section className="otv-modality-panel" data-testid="usage-cloud-billing-card">
          <div
            className="otv-section-head"
            style={{ flexWrap: 'wrap', gap: 'var(--od-space-10)' }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-8)', flexWrap: 'wrap' }}>
              <h2 className="otv-section-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--od-space-6)' }}>
                <Wallet size={14} aria-hidden="true" />
                <span>{tx('OpenDesign 云端工作区与余额', 'OpenDesign Cloud Workspace & Balance')}</span>
              </h2>
              <span
                className={scope.isTeam ? 'otv-badge otv-badge-accent' : 'otv-badge'}
                data-testid="usage-workspace-badge"
              >
                <Building2 size={11} aria-hidden="true" />
                <span>
                  {scope.isTeam
                    ? tx('团队 · {0}', 'Team · {0}', [scope.displayName])
                    : scope.kindLabel}
                </span>
              </span>
              {planLabel && <span className="otv-badge">{planLabel}</span>}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-8)', flexWrap: 'wrap' }}>
              {workspaces.length > 0 && (
                <SelectDropdown
                  size="md"
                  placement="bottom-end"
                  disabled={cloudBusy}
                  style={{ minWidth: 190, maxWidth: 260 }}
                  value={activeWorkspaceId}
                  testId="usage-workspace-select"
                  ariaLabel={tx('切换计费工作区', 'Switch billing workspace')}
                  onValueChange={async (nextWorkspaceId) => {
                    if (!nextWorkspaceId || nextWorkspaceId === activeWorkspaceId) return;
                    setCloudBusy(true);
                    const updated = await selectOpenDesignWorkspace(nextWorkspaceId);
                    setCloudBusy(false);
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
              )}
              <Button
                type="button"
                variant="secondary"
                size="md"
                loading={cloudBusy}
                data-testid="usage-refresh-cloud-btn"
                icon={cloudBusy ? undefined : <RefreshCw size={12} aria-hidden="true" />}
                onClick={() => void handleRefreshAll()}
              >
                <span>{tx('刷新余额', 'Refresh balance')}</span>
              </Button>
            </div>
          </div>

          <div className="otv-kpi-strip">
            <div className="otv-kpi-cell">
              <span className="otv-kpi-label">
                {scope.isTeam
                  ? tx('云端可用余额（{0}）', 'Cloud Balance ({0})', [scope.displayName])
                  : tx('云端可用余额（个人空间）', 'Cloud Balance (Personal)')}
              </span>
              <div className="otv-kpi-value" data-testid="usage-cloud-balance">
                {billing ? formatUsd(billing.balanceUsd) : '—'}
              </div>
              <span className="otv-kpi-sub">
                {billing
                  ? tx('OpenDesign 云端实时可用余额（独立于本地估算）', 'Live OpenDesign cloud balance (separate from local estimates)')
                  : accountStatus.billingSyncWarning
                    ? tx('云端余额暂未同步，请点击「刷新余额」重试', 'Balance sync failed — click Refresh balance')
                    : tx('点击「刷新余额」拉取实时额度', 'Click Refresh balance to sync live quota')}
              </span>
            </div>

            <div className="otv-kpi-cell">
              <span className="otv-kpi-label">
                {tx('当前计费主体', 'Active Billing Scope')}
              </span>
              <div className="otv-kpi-value" style={{ fontSize: 'var(--od-text-lg)' }}>
                {scope.displayName}
              </div>
              <span className="otv-kpi-sub">
                {scope.isTeam
                  ? tx('团队共享计费{0}', 'Team billing{0}', [accountStatus.workspaceRole ? ` · ${accountStatus.workspaceRole}` : ''])
                  : tx('个人账号 · {0}', 'Personal · {0}', [accountStatus.email ?? 'OpenDesign'])}
              </span>
            </div>

            <div className="otv-kpi-cell">
              <span className="otv-kpi-label">
                {tx('套餐与积分构成', 'Plan & Credit Breakdown')}
              </span>
              <div className="otv-kpi-value" style={{ fontSize: 'var(--od-text-lg)' }}>
                {planLabel ?? (tx('按量计费', 'Pay-as-you-go'))}
              </div>
              <span className="otv-kpi-sub">
                {billing &&
                (billing.subscriptionCreditsUsd !== undefined ||
                  billing.rechargeCreditsUsd !== undefined)
                  ? tx('套餐 {0} · 非订阅/充值 {1}', 'Plan {0} · Credits {1}', [formatUsd(billing.subscriptionCreditsUsd ?? 0), formatUsd(billing.rechargeCreditsUsd ?? 0)])
                  : billing?.planStatus
                    ? tx('订阅状态：{0}{1}', 'Status: {0}{1}', [billing.planStatus, billing.billingInterval ? ` (${billing.billingInterval})` : ''])
                    : tx('按当前所选工作区权限计费', 'Billed under active workspace permissions')}
              </span>
            </div>
          </div>
        </section>
      )}

      {/* Top Executive KPI Strip + Black-Card Savings Pass */}
      <div className="otv-usage-top-grid">
        <div className="otv-kpi-strip">
          <div className="otv-kpi-cell">
            <span className="otv-kpi-label">{t.usage.totalSpend}</span>
            <div className="otv-kpi-value" data-testid="usage-local-spend">
              ${summary.totalCostUsd.toFixed(4)}
            </div>
            <span className="otv-kpi-sub">
              {tx('本地画布估算累计（非云端余额）', 'Estimated local spend (not cloud balance)')}
            </span>
          </div>

          <div className="otv-kpi-cell">
            <span className="otv-kpi-label">{t.usage.totalGenerations}</span>
            <div className="otv-kpi-value">{summary.totalGenerations}</div>
            <span className="otv-kpi-sub">
              {tx('多模态生成调用', 'Total generation runs')}
            </span>
          </div>

          <div className="otv-kpi-cell">
            <span className="otv-kpi-label">{t.usage.seedanceBaseline}</span>
            <div className="otv-kpi-value">
              ${summary.estimatedSeedanceBaselineUsd.toFixed(4)}
            </div>
            <span className="otv-kpi-sub">
              {tx('旗舰基准同等用量', 'Equivalent flagship cost')}
            </span>
          </div>
        </div>

        <div className="otv-savings-pass">
          <div className="otv-savings-pass-top">
            <span className="otv-member-eyebrow">
              <Crown size={12} />
              <span>{t.usage.totalSavings}</span>
            </span>
            <span className="otv-savings-pass-pct">
              {summary.savingsPercent > 0
                ? tx('已省 {0}%', '{0}% saved', [summary.savingsPercent.toFixed(1)])
                : tx('1/10 成本路由', '1/10-Cost Routing')}
            </span>
          </div>

          <div className="otv-savings-pass-value-row">
            <span className="otv-savings-pass-value">
              ${summary.totalSavingsUsd.toFixed(4)}
            </span>
          </div>

          <div className="otv-savings-pass-foot">
            <span>{tierLabel}</span>
            <Button variant="plain"
              type="button"
              className="otv-savings-pass-link"
              onClick={() => openModal('pricing')}
            >
              <span>{tx('查看会员权益', 'View privileges')}</span>
              <ArrowRight size={12} />
            </Button>
          </div>
        </div>
      </div>

      {/* Modality Distribution — Segmented Proportion Bar + Clean Legend */}
      <section className="otv-modality-panel">
        <div className="otv-section-head">
          <h2 className="otv-section-title">{t.usage.byModality}</h2>
          {modalityEntries.length > 0 && (
            <span className="otv-section-meta">
              {tx('共 {0} 类创作模态', '{0} creative modalities', [modalityEntries.length])}
            </span>
          )}
        </div>

        {modalityEntries.length === 0 ? (
          <div className="otv-muted" style={{ fontSize: 'var(--od-text-sm)' }}>{t.usage.noData}</div>
        ) : (
          <>
            <div className="otv-modality-track" aria-hidden="true">
              {modalityEntries.map(([mod, stats], idx) => {
                const share =
                  modalityTotalCost > 0
                    ? Math.max((stats.costUsd / modalityTotalCost) * 100, 1.5)
                    : 100 / modalityEntries.length;
                return (
                  <div
                    key={mod}
                    className="otv-modality-seg"
                    style={{
                      flexGrow: share,
                      background: MODALITY_VIZ_COLORS[idx % MODALITY_VIZ_COLORS.length],
                    }}
                  />
                );
              })}
            </div>

            <div className="otv-modality-legend">
              {modalityEntries.map(([mod, stats], idx) => {
                const pct =
                  modalityTotalCost > 0
                    ? ((stats.costUsd / modalityTotalCost) * 100).toFixed(1)
                    : '0.0';
                return (
                  <div key={mod} className="otv-modality-item">
                    <div className="otv-modality-item-head">
                      <span
                        className="otv-modality-dot"
                        style={{
                          background: MODALITY_VIZ_COLORS[idx % MODALITY_VIZ_COLORS.length],
                        }}
                      />
                      <span>{formatModalityLabel(mod, isZh)}</span>
                    </div>
                    <div className="otv-modality-item-val">
                      ${stats.costUsd.toFixed(4)}
                    </div>
                    <div className="otv-modality-item-meta">
                      {tx('{0} 次 · {1}%', '{0} runs · {1}%', [stats.count, pct])}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </section>

      {/* Hairline-Divided Spend Ledgers */}
      <div className="otv-grid-2">
        <section className="otv-ledger-panel">
          <div className="otv-section-head">
            <h2 className="otv-section-title">{t.usage.byProject}</h2>
            <span className="otv-section-meta">
              {tx('{0} 个项目', '{0} projects', [sortedProjects.length])}
            </span>
          </div>

          {sortedProjects.length === 0 ? (
            <div className="otv-muted" style={{ fontSize: 'var(--od-text-sm)' }}>{t.usage.noData}</div>
          ) : (
            <div className="otv-ledger-list">
              {sortedProjects.map((row) => {
                const ratio = maxProjectCost > 0 ? (row.costUsd / maxProjectCost) * 100 : 0;
                return (
                  <Button variant="plain"
                    key={row.projectId}
                    type="button"
                    className="otv-ledger-row otv-ledger-row--interactive"
                    onClick={() => {
                      const proj = projects.find((p) => p.id === row.projectId);
                      void navigate(
                        buildWorkspacePath(
                          row.projectId,
                          'canvas',
                          proj?.activeCanvasId ?? proj?.canvases?.[0]?.id,
                        ),
                      );
                    }}
                  >
                    <div className="otv-ledger-main">
                      <span className="otv-ledger-title">{row.projectName}</span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-10)' }}>
                        <span className="otv-ledger-sub">
                          {row.generations} {tx('次生成', 'runs')}
                        </span>
                        {ratio > 0 && (
                          <span className="otv-ledger-bar-track" aria-hidden="true">
                            <span
                              className="otv-ledger-bar-fill"
                              style={{ width: `${Math.max(ratio, 4)}%`, display: 'block' }}
                            />
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="otv-ledger-right">
                      <span className="otv-ledger-cost">${row.costUsd.toFixed(4)}</span>
                      <ChevronRight size={14} className="otv-ledger-chevron" />
                    </div>
                  </Button>
                );
              })}
            </div>
          )}
        </section>

        <section className="otv-ledger-panel">
          <div className="otv-section-head">
            <h2 className="otv-section-title">{t.usage.byModel}</h2>
            <span className="otv-section-meta">
              {tx('按花费排序', 'Ranked by spend')}
            </span>
          </div>

          {topModels.length === 0 ? (
            <div className="otv-muted" style={{ fontSize: 'var(--od-text-sm)' }}>{t.usage.noData}</div>
          ) : (
            <div className="otv-ledger-list">
              {topModels.map((m) => {
                const ratio = maxModelCost > 0 ? (m.costUsd / maxModelCost) * 100 : 0;
                const friendlyName = formatFriendlyModelName(m.modelId, modelNameLookup);
                const hint = formatModelCategoryHint(m.modelId, isZh);
                return (
                  <div key={m.modelId} className="otv-ledger-row" title={m.modelId}>
                    <div className="otv-ledger-main">
                      <span className="otv-ledger-title">{friendlyName}</span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-10)' }}>
                        <span className="otv-ledger-sub">{hint}</span>
                        {ratio > 0 && (
                          <span className="otv-ledger-bar-track" aria-hidden="true">
                            <span
                              className="otv-ledger-bar-fill"
                              style={{ width: `${Math.max(ratio, 4)}%`, display: 'block' }}
                            />
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="otv-ledger-right">
                      <span className="otv-ledger-count">
                        {tx('{0} 次', '{0}x', [m.count])}
                      </span>
                      <span className="otv-ledger-cost">${m.costUsd.toFixed(4)}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
