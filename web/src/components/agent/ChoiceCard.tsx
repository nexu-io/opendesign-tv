import React, { useMemo, useState } from 'react';
import { Check, Sparkles } from 'lucide-react';
import type { AgentChoiceCard, AgentChoiceCardResponse } from '@shared/agent-types';
import {
  resolveChoiceCardDefaultSelections,
  summarizeChoiceCardSelections,
} from '@shared/agent-utils';
import { Button } from 'open-design-ui/button';
import { tx } from '@/i18n/runtime';

function formatChoiceSummary(
  items: Array<{ groupId: string; groupLabel: string; optionLabels: string[] }>,
): string {
  return items
    .map((g) => `${g.groupLabel}: ${g.optionLabels.join(', ')}`)
    .join(' · ');
}

export interface ChoiceCardProps {
  card: AgentChoiceCard;
  submittedResponse?: AgentChoiceCardResponse;
  disabled?: boolean;
  isZh?: boolean;
  onSubmit: (summaryText: string, response: AgentChoiceCardResponse) => void;
}

export const ChoiceCard: React.FC<ChoiceCardProps> = ({
  card,
  submittedResponse,
  disabled = false,
  isZh = true,
  onSubmit,
}) => {
  const effectiveSubmission = submittedResponse ?? (card.submitted
    ? {
        cardId: card.id,
        selections: card.submitted.selections,
        usedDefaults: card.submitted.usedDefaults,
      }
    : undefined);

  const initialSelections = useMemo(
    () => effectiveSubmission?.selections ?? resolveChoiceCardDefaultSelections(card),
    [card, effectiveSubmission],
  );
  const [selections, setSelections] = useState<Record<string, string[]>>(initialSelections);

  const toggleOption = (groupId: string, optionId: string, mode: 'single' | 'multi') => {
    if (disabled || effectiveSubmission) return;
    setSelections((prev) => {
      const cur = prev[groupId] ?? [];
      if (mode === 'single') {
        return { ...prev, [groupId]: [optionId] };
      }
      const exists = cur.includes(optionId);
      const next = exists ? cur.filter((id) => id !== optionId) : [...cur, optionId];
      return { ...prev, [groupId]: next };
    });
  };

  if (effectiveSubmission) {
    const summary = formatChoiceSummary(
      summarizeChoiceCardSelections(card, effectiveSubmission.selections),
    );
    return (
      <div className="otv-choice-card is-submitted">
        <div className="otv-choice-card-header">
          <span className="otv-choice-title">
            <Check size={14} />
            <span>{card.title}</span>
          </span>
          <span className="otv-choice-done-badge">{tx('已选定', 'Selected')}</span>
        </div>
        {summary && <div className="otv-choice-submitted-summary">{summary}</div>}
      </div>
    );
  }

  const handleConfirm = (usedDefaults: boolean) => {
    const chosen = usedDefaults ? resolveChoiceCardDefaultSelections(card) : selections;
    const summaryText = formatChoiceSummary(summarizeChoiceCardSelections(card, chosen));
    onSubmit(summaryText || card.title, {
      cardId: card.id,
      selections: chosen,
      usedDefaults,
    });
  };

  return (
    <div className="otv-choice-card">
      <div className="otv-choice-card-header">
        <span className="otv-choice-title">
          <Sparkles size={14} />
          <span>{card.title}</span>
        </span>
      </div>
      {card.subtitle && <div className="otv-choice-subtitle">{card.subtitle}</div>}

      <div className="otv-choice-groups">
        {card.groups.map((group) => {
          const picked = selections[group.id] ?? [];
          return (
            <div key={group.id} className="otv-choice-group">
              <div className="otv-choice-group-label">
                <span>{group.label}</span>
                <span className="otv-choice-group-mode">
                  {group.selectionMode === 'multi' ? (tx('可多选', 'Multi')) : tx('单选', 'Single')}
                </span>
              </div>
              <div className="otv-choice-options">
                {group.options.map((opt) => {
                  const selected = picked.includes(opt.id);
                  const isDefault = group.defaultOptionIds.includes(opt.id);
                  return (
                    <Button variant="plain"
                      key={opt.id}
                      type="button"
                      disabled={disabled}
                      className={`otv-choice-option ${selected ? 'is-selected' : ''}`}
                      onClick={() => toggleOption(group.id, opt.id, group.selectionMode)}
                    >
                      <div className="otv-choice-option-top">
                        <span className="otv-choice-option-label">{opt.label}</span>
                        {isDefault && (
                          <span className="otv-choice-rec-tag">{tx('推荐', 'Rec')}</span>
                        )}
                      </div>
                      {opt.description && (
                        <div className="otv-choice-option-desc">{opt.description}</div>
                      )}
                    </Button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      <div className="otv-choice-actions">
        <Button
          variant="secondary"
          size="sm"
          type="button"
          disabled={disabled}
          onClick={() => handleConfirm(true)}
        >
          {card.defaultActionLabel || (tx('按推荐默认开始', 'Start with defaults'))}
        </Button>
        <Button
          variant="primary"
          size="sm"
          type="button"
          disabled={disabled}
          onClick={() => handleConfirm(false)}
        >
          {card.confirmActionLabel || (tx('确认并继续', 'Confirm'))}
        </Button>
      </div>
    </div>
  );
};
