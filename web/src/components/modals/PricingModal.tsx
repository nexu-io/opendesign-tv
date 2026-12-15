import { ArrowUpRight, Check, Crown, Gem, LogIn, X } from 'lucide-react';
import { CURATED_MODELS, FLAGSHIP_VIDEO_BENCHMARK_USD_PER_SEC } from '@shared/model-presets';
import { useAppStore, useI18n } from '../../store/useAppStore';
import { Button } from 'open-design-ui/button';
import { AttributedOutboundLink } from '../common/AttributedOutboundLink';
import { tx } from '@/i18n/runtime';

function formatVideoModeLabel(modes: string[] | undefined, isZh: boolean): string {
  if (!modes || modes.length === 0) return tx('视频生成', 'Video');
  if (modes.includes('image-to-video') && modes.includes('text-to-video')) {
    return tx('图生 / 文生视频', 'Image & Text to Video');
  }
  if (modes.includes('image-to-video')) return tx('图生视频 · 分镜动画', 'Image to Video');
  if (modes.includes('text-to-video')) return tx('文生视频 · 创意直出', 'Text to Video');
  return tx('视频生成', 'Video');
}

export function PricingModal() {
  const t = useI18n();
  const locale = useAppStore((s) => s.locale);
  const isZh = locale === 'zh-CN';
  const accountStatus = useAppStore((s) => s.accountStatus);
  const loginOpenDesign = useAppStore((s) => s.loginOpenDesign);
  const closeModal = useAppStore((s) => s.closeModal);
  const openModal = useAppStore((s) => s.openModal);

  const budgetVideos = CURATED_MODELS.filter(
    (m) => m.modality === 'video' && m.costTier === 'budget-10x',
  ).slice(0, 4);

  const isMember = Boolean(accountStatus?.signedIn);
  const memberLabel = isMember
    ? accountStatus?.displayName || accountStatus?.email || 'OpenDesign Cloud'
    : null;

  return (
    <div className="otv-modal-backdrop" onClick={closeModal} data-testid="pricing-modal">
      <div className="otv-modal otv-modal-membership" onClick={(e) => e.stopPropagation()}>
        <div className="otv-modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Gem size={16} style={{ color: 'var(--otv-member-ink)' }} />
            <h2 className="otv-modal-title">{t.modals.pricingTitle}</h2>
          </div>
          <Button variant="plain"
            type="button"
            className="otv-icon-btn"
            onClick={closeModal}
            aria-label={t.app.close}
          >
            <X size={16} />
          </Button>
        </div>

        <div className="otv-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          {/* Black-Card Membership Hero Pass */}
          <section className="otv-member-pass">
            <div className="otv-member-pass-top">
              <div style={{ minWidth: 0 }}>
                <div className="otv-member-eyebrow">
                  <Crown size={12} />
                  <span>{tx('OpenTV 会员与成本优势', 'OpenTV Membership & Cost Advantage')}</span>
                </div>
                <h3 className="otv-member-pass-title">
                  {tx('影视级 AI 短剧制作，成本直降 80%–90%', 'Cinema-grade AI short dramas at 1/10th the cost')}
                </h3>
                <p className="otv-member-pass-desc">
                  {tx('智能优选 MiniMax H3、HappyWan 与 Nano Banana 3 等高性价比通道，在保持成片质感的同时大幅降低每一集的创作预算。', 'Smart routing across MiniMax H3, HappyWan, and Nano Banana 3 cuts episode budgets dramatically without compromising cinematic output.')}
                </p>
              </div>

              <span className="otv-member-status-pill">
                <Gem size={12} style={{ color: 'var(--otv-pass-gold)' }} />
                <span>
                  {isMember
                    ? tx('已开通 · {0}', 'Active · {0}', [memberLabel])
                    : tx('当前 · 本地创作版', 'Current · Local Studio')}
                </span>
              </span>
            </div>

            <div className="otv-member-pass-metrics">
              <div className="otv-member-pass-metric">
                <span className="otv-member-pass-metric-val">$0.015 /s</span>
                <span className="otv-member-pass-metric-label">
                  {tx('优选视频生成起步价', 'Lowest video rate')}
                </span>
              </div>
              <div className="otv-member-pass-metric">
                <span className="otv-member-pass-metric-val">{tx('最高省 88%', 'Up to 88% off')}</span>
                <span className="otv-member-pass-metric-label">
                  {tx('对比旗舰基准 ${0}/s', 'vs flagship ${0}/s', [FLAGSHIP_VIDEO_BENCHMARK_USD_PER_SEC])}
                </span>
              </div>
              <div className="otv-member-pass-metric">
                <span className="otv-member-pass-metric-val">~$0.45</span>
                <span className="otv-member-pass-metric-label">
                  {tx('60 秒 12 镜短剧预估成本', 'Est. 60s 12-shot episode')}
                </span>
              </div>
            </div>
          </section>

          {/* Two Balanced Membership Tiers */}
          <section className="otv-plan-grid">
            <div className="otv-plan-card">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-14)' }}>
                <div className="otv-plan-head">
                  <div className="otv-plan-title-row">
                    <span className="otv-plan-name">
                      {tx('开源本地版', 'Local Studio')}
                    </span>
                    <span className="otv-plan-tag">
                      {tx('永久免费', 'Free Forever')}
                    </span>
                  </div>
                  <p className="otv-plan-desc">
                    {tx('使用自己的模型密钥直连各大平台，零平台加价，素材与项目完全留在本地。', 'Connect your own model keys with zero markup. Projects and media stay 100% local.')}
                  </p>
                </div>

                <ul className="otv-plan-perks">
                  <li>
                    <Check size={14} className="otv-plan-perk-icon" />
                    <span>{tx('无限画布、故事板分镜与本地成片导出', 'Unlimited canvases, storyboards & local video export')}</span>
                  </li>
                  <li>
                    <Check size={14} className="otv-plan-perk-icon" />
                    <span>{tx('支持直连 600+ 实时多模态创作模型', 'Direct access to 600+ multimodal creative models')}</span>
                  </li>
                  <li>
                    <Check size={14} className="otv-plan-perk-icon" />
                    <span>{tx('本地项目目录实时同步与外部 Agent 协同', 'Live local folder sync & external creative agent workflow')}</span>
                  </li>
                </ul>
              </div>

              <Button
                variant="plain"
                type="button"
                className="otv-btn otv-plan-cta otv-plan-cta--secondary"
                onClick={() => openModal('settings', 'models')}
              >
                {tx('配置我的模型密钥', 'Configure Model Keys')}
              </Button>
            </div>

            <div className="otv-plan-card otv-plan-card--featured" data-testid="pricing-opendesign-card">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-14)' }}>
                <div className="otv-plan-head">
                  <div className="otv-plan-title-row">
                    <span className="otv-plan-name">OpenDesign Cloud · Plus+</span>
                    <span className="otv-plan-tag otv-plan-tag--member">
                      <Crown size={11} />
                      <span>
                        {isMember
                          ? tx('当前权益', 'Active')
                          : tx('推荐 · 含多模态', 'Multimodal')}
                      </span>
                    </span>
                  </div>
                  <p className="otv-plan-desc">
                    {tx('一键登录免配多家密钥，托管生图 / 生视频 / 生音频与高并发批量出片需 Go Plus 及以上（Go 套餐仅含文本/代码模型）。', 'Sign in once with zero API keys. Hosted image, video, audio & higher batch concurrency require Go Plus or above (Go covers text/code only).')}
                  </p>
                </div>

                <ul className="otv-plan-perks">
                  <li>
                    <Check size={14} className="otv-plan-perk-icon" />
                    <span>{tx('Go Plus 起解锁全套托管图/视/音多模态模型', 'Go Plus+ unlocks hosted image, video & audio models')}</span>
                  </li>
                  <li>
                    <Check size={14} className="otv-plan-perk-icon" />
                    <span>{tx('更高并发队列，适合多镜头短漫剧批量连跑', 'Higher concurrency for multi-shot short drama batches')}</span>
                  </li>
                  <li>
                    <Check size={14} className="otv-plan-perk-icon" />
                    <span>{tx('云端算力与本地自配密钥随时无缝混用切换', 'Mix cloud models with your local keys anytime')}</span>
                  </li>
                </ul>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--od-space-8)' }}>
                {isMember ? (
                  <>
                    <AttributedOutboundLink
                      targetKind="billing_plan"
                      hookId="pricing_modal_upgrade"
                      area="pricing_modal"
                      element="open_upgrade"
                      recommendedPlan="plus"
                      variant="primary"
                      size="lg"
                      testId="pricing-modal-upgrade-link"
                      icon={<ArrowUpRight size={13} aria-hidden="true" />}
                    >
                      <span>{tx('升级 Plus / 管理订阅', 'Upgrade to Plus')}</span>
                    </AttributedOutboundLink>
                    <AttributedOutboundLink
                      targetKind="billing_recharge"
                      hookId="pricing_modal_recharge"
                      area="pricing_modal"
                      element="open_recharge"
                      variant="secondary"
                      size="lg"
                      testId="pricing-modal-recharge-link"
                      icon={<ArrowUpRight size={13} aria-hidden="true" />}
                    >
                      <span>{tx('充值云端积分', 'Top up Credits')}</span>
                    </AttributedOutboundLink>
                  </>
                ) : (
                  <>
                    <Button
                      type="button"
                      variant="primary"
                      size="lg"
                      data-testid="pricing-modal-signin-btn"
                      icon={<LogIn size={13} aria-hidden="true" />}
                      onClick={() => void loginOpenDesign({ hookId: 'pricing_modal_signin' })}
                    >
                      <span>{tx('登录开通 OpenDesign Cloud', 'Sign in to OpenDesign Cloud')}</span>
                    </Button>
                    <AttributedOutboundLink
                      targetKind="pricing"
                      hookId="pricing_modal_plans"
                      area="pricing_modal"
                      element="open_pricing"
                      recommendedPlan="plus"
                      variant="secondary"
                      size="lg"
                      testId="pricing-modal-plans-link"
                      icon={<ArrowUpRight size={13} aria-hidden="true" />}
                    >
                      <span>{tx('查看 Plus+ 套餐', 'View Plus+ Plans')}</span>
                    </AttributedOutboundLink>
                  </>
                )}
              </div>
            </div>
          </section>

          {/* Clean Editorial Benchmark Table */}
          <section style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-10)' }}>
            <div className="otv-section-head">
              <h3 className="otv-section-title">
                {tx('精选 1/10 成本视频模型参考', 'Curated 1/10-Cost Video Models')}
              </h3>
              <span className="otv-section-meta">
                {tx('对比旗舰 Seedance 2.5 (${0}/s)', 'Compared with Seedance 2.5 (${0}/s)', [FLAGSHIP_VIDEO_BENCHMARK_USD_PER_SEC])}
              </span>
            </div>

            <div className="otv-editorial-table">
              <div className="otv-editorial-row otv-editorial-row--head">
                <span>{tx('模型', 'Model')}</span>
                <span>{tx('适用场景', 'Best For')}</span>
                <span style={{ textAlign: 'right' }}>{tx('单价', 'Rate')}</span>
                <span style={{ textAlign: 'right', minWidth: 58 }}>{tx('节省', 'Savings')}</span>
              </div>

              {budgetVideos.map((m) => {
                const savingPct = m.priceUsd
                  ? Math.round((1 - m.priceUsd / FLAGSHIP_VIDEO_BENCHMARK_USD_PER_SEC) * 100)
                  : null;
                return (
                  <div key={m.id} className="otv-editorial-row" title={m.id}>
                    <span className="otv-editorial-model-name">{m.displayName}</span>
                    <span className="otv-editorial-model-tag">
                      {formatVideoModeLabel(m.supportedModes, isZh)}
                    </span>
                    <span className="otv-editorial-price">{m.priceLabel}</span>
                    <span className="otv-editorial-saving">
                      {savingPct !== null ? (tx('省 {0}%', '-{0}%', [savingPct])) : '—'}
                    </span>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
