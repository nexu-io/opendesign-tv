import type { AccountStatus, OpenDesignWorkspaceSummary } from '@shared/types';

import { tx } from '@/i18n/runtime';
export function formatUsd(value: number | undefined | null, decimals = 4): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return `$${value.toFixed(decimals)}`;
}

export function formatCompactUsd(value: number | undefined | null): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  if (value === 0) return '$0.0000';
  if (value >= 10) return `$${value.toFixed(2)}`;
  return `$${value.toFixed(4)}`;
}

export function formatPlanTierLabel(plan: string | undefined, isZh: boolean): string | null {
  const normalized = plan?.trim().toLowerCase();
  if (!normalized) return null;
  switch (normalized) {
    case 'pro':
      return 'Pro';
    case 'go':
      return 'Go';
    case 'team':
      return tx('Team 团队版', 'Team');
    case 'enterprise':
      return tx('Enterprise 企业版', 'Enterprise');
    case 'free':
      return tx('Free 免费版', 'Free');
    default:
      return plan!.trim().toUpperCase();
  }
}

export function formatWorkspaceScope(
  account: AccountStatus | null | undefined,
  isZh: boolean,
): {
  isTeam: boolean;
  kindLabel: string;
  displayName: string;
  shortBadge: string;
} {
  const isTeam = account?.workspaceType === 'team';
  const rawName = account?.workspaceName?.trim() || account?.activeWorkspace?.workspaceName?.trim();
  if (isTeam) {
    const displayName = rawName || account?.workspaceId || (tx('团队工作区', 'Team workspace'));
    return {
      isTeam: true,
      kindLabel: tx('团队工作区', 'Team workspace'),
      displayName,
      shortBadge: displayName,
    };
  }
  const displayName = rawName || (tx('个人空间', 'Personal space'));
  return {
    isTeam: false,
    kindLabel: tx('个人空间', 'Personal space'),
    displayName,
    shortBadge: tx('个人', 'Personal'),
  };
}

export function formatWorkspaceOptionLabel(
  workspace: OpenDesignWorkspaceSummary,
  isZh: boolean,
): string {
  const prefix =
    workspace.workspaceType === 'team'
      ? tx('团队', 'Team')
      : tx('个人', 'Personal');
  const roleSuffix =
    workspace.workspaceType === 'team' && workspace.role ? ` (${workspace.role})` : '';
  return `${prefix} · ${workspace.workspaceName}${roleSuffix}`;
}
