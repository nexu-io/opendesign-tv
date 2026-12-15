import { safeRechargeUrl, type LinkBilling } from '@shared/link-billing';

import { getRuntimeLocale, tx } from '@/i18n/runtime';
export function BillingNotice({ billing, zh }: { billing: LinkBilling; zh: boolean }) {
  const tier = billing.code === 'tier_limit_exceeded';
  const reset = billing.resetAt && new Date(billing.resetAt);
  const resetLabel = reset && Number.isFinite(reset.getTime())
    ? reset.toLocaleString(getRuntimeLocale()) : '';
  return (
    <span>
      {tier ? (tx('已达到 OpenDesign 套餐限额。', 'OpenDesign plan limit reached. '))
        : (tx('OpenDesign 余额或套餐额度不足。', 'Insufficient OpenDesign credits or plan allowance. '))}
      {resetLabel && (tx('套餐额度将于 {0} 重置。', 'Plan allowance resets at {0}. ', [resetLabel]))}
      <a href={safeRechargeUrl(billing.rechargeUrl)} target="_blank" rel="noopener noreferrer">
        {tx('充值或升级套餐', 'Top up or upgrade')}
      </a>
    </span>
  );
}
