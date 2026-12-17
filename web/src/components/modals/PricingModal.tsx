import { useCallback, useEffect, useState } from 'react';
import RiArrowRightUpLine from 'open-design-ui/icons/arrow-right-up-line';
import RiCheckLine from 'open-design-ui/icons/check-line';
import RiCloseLine from 'open-design-ui/icons/close-line';
import RiKey2Line from 'open-design-ui/icons/key-2-line';
import RiLoginBoxLine from 'open-design-ui/icons/login-box-line';
import RiVipCrown2Line from 'open-design-ui/icons/vip-crown-2-line';
import RiVipDiamondLine from 'open-design-ui/icons/vip-diamond-line';
import { Button } from 'open-design-ui/button';
import { cn } from 'open-design-ui/cn';
import { IconButton } from 'open-design-ui/icon-button';
import type { OpenTvHookId } from '@shared/tracking-config';
import { membership } from '../../i18n/membership';
import { canManageWorkspaceBilling, formatPlanTierLabel, pendingPlanLabel } from '../../utils/accountBilling';
import { isPaidMultimodalPlan } from '../../utils/monetization';
import { planLabel, useAppStore } from '../../store/useAppStore';
import { useI18n } from '../../store/useI18n';
import { AttributedOutboundLink } from '../common/AttributedOutboundLink';
import { ConfirmBillingWorkspace } from '../common/ConfirmBillingWorkspace';
import { LazyStyle } from '../common/LazyStyle';
import { WorkspaceBillingActions } from '../common/WorkspaceBillingActions';
import pricingModalCss from './pricing-modal.css?inline';
import { createTrackingEntryId, trackUiClick } from '../../tracking/tracert';
import { useElementViewed } from '../../tracking/useElementViewed';

type BillingInterval = 'year' | 'month';

interface TierSpec {
  readonly id: 'plus' | 'pro' | 'max';
  readonly name: string;
  readonly featured?: boolean;
  readonly monthlyPrice: number;
  readonly yearlyPerMonth: number;
  readonly yearlyTotal: number;
  readonly monthlyCredits: number;
  readonly perksZh: readonly string[];
  readonly perksEn: readonly string[];
}

const PLAN_TIERS: readonly TierSpec[] = [
  {
    id: 'plus',
    name: 'Plus',
    monthlyPrice: 20,
    yearlyPerMonth: 14,
    yearlyTotal: 168,
    monthlyCredits: 20,
    perksZh: [
      '解锁全部生图、视频与配音模型',
      '每月 $20 云端创作额度',
      '画布工作流与成片无水印导出',
    ],
    perksEn: [
      'All image, video & audio models',
      '$20 monthly cloud credits',
      'Watermark-free canvas & export',
    ],
  },
  {
    id: 'pro',
    name: 'Pro',
    featured: true,
    monthlyPrice: 100,
    yearlyPerMonth: 70,
    yearlyTotal: 840,
    monthlyCredits: 120,
    perksZh: [
      '每月 $120 云端创作额度（多送 20%）',
      '高并发多镜头批量生成队列',
      '优选 MiniMax H3 / HappyWan 等低成本通道',
    ],
    perksEn: [
      '$120 monthly cloud credits (+20% bonus)',
      'High-concurrency multi-shot batches',
      'Smart 1/10-cost MiniMax H3 & HappyWan routing',
    ],
  },
  {
    id: 'max',
    name: 'Max',
    monthlyPrice: 200,
    yearlyPerMonth: 140,
    yearlyTotal: 1680,
    monthlyCredits: 300,
    perksZh: [
      '每月 $300 云端创作额度（多送 50%）',
      '整剧级最高并发与优先通道',
      '适合日更短剧与高频漫剧制作',
    ],
    perksEn: [
      '$300 monthly cloud credits (+50% bonus)',
      'Top-priority full-series concurrency',
      'Built for daily short drama production',
    ],
  },
];

export function PricingModal({ triggerHookId }: { triggerHookId?: OpenTvHookId } = {}) {
  const t = useI18n();
  const locale = useAppStore((s) => s.locale);
  const copy = membership[locale];
  const isZh = locale === 'zh-CN';
  const accountStatus = useAppStore((s) => s.accountStatus);
  const standalone = useAppStore((s) => s.standalone);
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const loginOpenDesign = useAppStore((s) => s.loginOpenDesign);
  const closeModal = useAppStore((s) => s.closeModal);
  const openModal = useAppStore((s) => s.openModal);
  const [entryId, setEntryId] = useState<string>(() => createTrackingEntryId());
  const [viewKey] = useState<string>(() => `pricing_modal:${entryId}`);
  const effectiveHookId: OpenTvHookId = triggerHookId ?? 'pricing_modal_plans';

  useElementViewed(true, viewKey, 'pricing_modal', 'modal', {
    hook_id: effectiveHookId,
    entry_id: entryId,
    ...(activeProjectId ? { work_id: activeProjectId } : {}),
  });

  const handleDismiss = useCallback(() => {
    trackUiClick('pricing_modal', 'dismiss', {
      hook_id: effectiveHookId,
      entry_id: entryId,
      ...(activeProjectId ? { work_id: activeProjectId } : {}),
    });
    closeModal();
  }, [activeProjectId, closeModal, effectiveHookId, entryId]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing) {
        e.preventDefault();
        e.stopImmediatePropagation();
        handleDismiss();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [handleDismiss]);

  const [interval, setInterval] = useState<BillingInterval>('year');

  const expired = useAppStore((s) => s.sessionExpired);
  const workspace = !expired && accountStatus?.activeWorkspace;
  const signedIn = Boolean(accountStatus?.signedIn);
  const tier = useAppStore(planLabel);
  const plan = expired || accountStatus?.workspaceConfirmationRequired ? undefined : tier;
  const normalizedPlan = plan?.trim().toLowerCase();
  const isMember = signedIn && isPaidMultimodalPlan(plan);
  const memberLabel = formatPlanTierLabel(plan, isZh) ?? pendingPlanLabel(isZh);
  const nonOwnerMember = Boolean(
    standalone &&
      !expired &&
      accountStatus?.signedIn &&
      !accountStatus.workspaceConfirmationRequired &&
      !canManageWorkspaceBilling(accountStatus),
  );

  return (
    <div className="otv-modal-backdrop" onClick={handleDismiss} data-testid="pricing-modal">
      <LazyStyle id="pricing-modal" css={pricingModalCss} />
      <div className="otv-modal otv-modal-membership" onClick={(e) => e.stopPropagation()}>
        <div className="otv-modal-header">
          <div className="otv-pricing-header-lead">
            <RiVipDiamondLine size={16} aria-hidden="true" />
            <h2 className="otv-modal-title">{isZh ? '升级套餐' : 'Upgrade Plan'}</h2>
            <span className="otv-member-status-pill">
              <span>{copy.current(signedIn ? memberLabel : copy.local)}</span>
            </span>
          </div>
          <IconButton
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleDismiss}
            aria-label={t.app.close}
            icon={<RiCloseLine size={16} aria-hidden="true" />}
          />
        </div>

        <div className="otv-modal-body otv-pricing-body">
          <div className="otv-pricing-toolbar">
            <div
              className="otv-billing-toggle"
              role="radiogroup"
              aria-label={isZh ? '计费周期' : 'Billing interval'}
            >
              <Button
                type="button"
                variant="plain"
                role="radio"
                aria-checked={interval === 'year'}
                className={cn('otv-billing-toggle-btn', interval === 'year' && 'is-active')}
                data-testid="pricing-interval-year"
                onClick={() => setInterval('year')}
              >
                <span>{isZh ? '按年订阅' : 'Yearly'}</span>
                <span className="otv-billing-save-pill">{isZh ? '省 30%' : 'Save 30%'}</span>
              </Button>
              <Button
                type="button"
                variant="plain"
                role="radio"
                aria-checked={interval === 'month'}
                className={cn('otv-billing-toggle-btn', interval === 'month' && 'is-active')}
                data-testid="pricing-interval-month"
                onClick={() => setInterval('month')}
              >
                <span>{isZh ? '按月订阅' : 'Monthly'}</span>
              </Button>
            </div>

            {!signedIn ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                data-testid="pricing-modal-signin-btn"
                icon={<RiLoginBoxLine size={13} aria-hidden="true" />}
                onClick={() => void loginOpenDesign({ hookId: 'pricing_modal_signin', entryId })}
              >
                <span>{isZh ? '登录账号' : 'Sign in'}</span>
              </Button>
            ) : nonOwnerMember ? (
              <WorkspaceBillingActions>{null}</WorkspaceBillingActions>
            ) : accountStatus?.workspaceConfirmationRequired ? (
              <ConfirmBillingWorkspace />
            ) : (
              <span className="otv-pricing-workspace-note">
                {workspace
                  ? t.app.verifyBillingWorkspace(workspace.workspaceName)
                  : !expired && accountStatus?.personalWithoutWorkspace
                    ? t.app.verifyPersonalBilling
                    : t.app.selectBillingWorkspace}
              </span>
            )}
          </div>

          <section className="otv-plan-grid" data-testid="pricing-plan-grid">
            {PLAN_TIERS.map((planSpec) => {
              const displayPrice = interval === 'year' ? planSpec.yearlyPerMonth : planSpec.monthlyPrice;
              const isCurrentTier = signedIn && normalizedPlan === planSpec.id;
              const billingSubline =
                interval === 'year'
                  ? isZh
                    ? `$${planSpec.yearlyTotal} / 年 · 每月 $${planSpec.monthlyCredits} 创作额度`
                    : `$${planSpec.yearlyTotal}/yr · $${planSpec.monthlyCredits}/mo credits`
                  : isZh
                    ? `按月计费 · 每月 $${planSpec.monthlyCredits} 创作额度`
                    : `Billed monthly · $${planSpec.monthlyCredits}/mo credits`;

              const ctaLabel = isCurrentTier
                ? copy.manage
                : planSpec.id === 'pro' && isMember
                  ? copy.manage
                  : isZh
                    ? `选择 ${planSpec.name}`
                    : `Get ${planSpec.name}`;

              const primaryCtaLabel =
                planSpec.id === 'pro' && !isMember
                  ? isZh
                    ? '立即开通 Pro'
                    : 'Upgrade to Pro'
                  : ctaLabel;

              const badgeText = isCurrentTier
                ? isZh
                  ? '当前权益'
                  : 'Active'
                : planSpec.featured
                  ? isMember && normalizedPlan !== 'plus' && normalizedPlan !== 'max'
                    ? isZh
                      ? '当前权益'
                      : 'Active'
                    : isZh
                      ? '推荐'
                      : 'Popular'
                  : null;

              const ctaVariant = planSpec.featured ? 'primary' : 'secondary';
              const ctaTestId = planSpec.featured
                ? signedIn
                  ? 'pricing-modal-upgrade-link'
                  : 'pricing-modal-plans-link'
                : `pricing-modal-${planSpec.id}-link`;

              const perks = isZh ? planSpec.perksZh : planSpec.perksEn;

              return (
                <div
                  key={planSpec.id}
                  className={cn('otv-plan-card', planSpec.featured && 'otv-plan-card--featured')}
                  data-testid={planSpec.featured ? 'pricing-opendesign-card' : `pricing-card-${planSpec.id}`}
                >
                  <div className="otv-plan-head">
                    <div className="otv-plan-title-row">
                      <span className="otv-plan-name">{planSpec.name}</span>
                      {badgeText && (
                        <span className={cn('otv-plan-tag', planSpec.featured && 'otv-plan-tag--member')}>
                          {planSpec.featured && <RiVipCrown2Line size={11} aria-hidden="true" />}
                          <span>{badgeText}</span>
                        </span>
                      )}
                    </div>

                    <div className="otv-plan-price-row">
                      <span className="otv-plan-price-amount">${displayPrice}</span>
                      <span className="otv-plan-price-unit">{isZh ? '/ 月' : '/ mo'}</span>
                    </div>
                    <p className="otv-plan-desc">{billingSubline}</p>
                  </div>

                  {nonOwnerMember ? (
                    <Button
                      type="button"
                      variant={ctaVariant}
                      size="lg"
                      disabled
                      className="otv-plan-cta"
                    >
                      <span>{primaryCtaLabel}</span>
                    </Button>
                  ) : (
                    <AttributedOutboundLink
                      targetKind={signedIn ? 'billing_plan' : 'pricing'}
                      hookId={signedIn ? 'pricing_modal_upgrade' : 'pricing_modal_plans'}
                      entryId={entryId}
                      onEntryIdRotated={setEntryId}
                      area="pricing_modal"
                      element={signedIn ? 'open_upgrade' : 'open_pricing'}
                      recommendedPlan={planSpec.id}
                      variant={ctaVariant}
                      size="lg"
                      className="otv-plan-cta"
                      testId={ctaTestId}
                      icon={<RiArrowRightUpLine size={13} aria-hidden="true" />}
                    >
                      <span>{primaryCtaLabel}</span>
                    </AttributedOutboundLink>
                  )}

                  <ul className="otv-plan-perks">
                    {perks.map((perk) => (
                      <li key={perk}>
                        <RiCheckLine size={14} className="otv-plan-perk-icon" aria-hidden="true" />
                        <span>{perk}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </section>

          <div className="otv-pricing-footer">
            <div>
              {!nonOwnerMember && (
                <AttributedOutboundLink
                  targetKind={signedIn ? 'billing_recharge' : 'pricing'}
                  hookId="pricing_modal_recharge"
                  entryId={entryId}
                  onEntryIdRotated={setEntryId}
                  area="pricing_modal"
                  element="open_recharge"
                  variant="ghost"
                  size="sm"
                  testId="pricing-modal-recharge-link"
                  icon={<RiArrowRightUpLine size={13} aria-hidden="true" />}
                >
                  <span>{isZh ? '按需充值云端积分' : 'Top up cloud credits'}</span>
                </AttributedOutboundLink>
              )}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="pricing-modal-keys-btn"
              icon={<RiKey2Line size={13} aria-hidden="true" />}
              onClick={() => {
                trackUiClick('pricing_modal', 'open_byok', {
                  hook_id: effectiveHookId,
                  entry_id: entryId,
                  ...(activeProjectId ? { work_id: activeProjectId } : {}),
                });
                openModal('settings', 'models');
              }}
            >
              <span>{isZh ? '使用自有模型密钥' : 'Use own model keys'}</span>
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
