import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Cpu,
  RefreshCw,
  Search,
  Sparkles,
  Star,
  Wrench,
} from 'lucide-react';
import {
  agentSupportsOpenTvTools,
  formatReasoningLabel,
  getAgentModelItems,
  matchSupportedReasoning,
} from '@shared/agent-utils';
import type { AgentModelOption, LocalAgentInfo } from '@shared/types';
import { isModelAvailable } from '@shared/model-capabilities';
import { useAgentTextModels, useAppStore } from '@/store/useAppStore';
import { Button } from 'open-design-ui/button';
import { tx } from '@/i18n/runtime';

const FAVORITES_KEY = 'opentv.agent.favorites.v1';
const MEMORY_KEY = 'opentv.agent.memory.v1';

interface FavoriteItem {
  agentId: string;
  modelId: string;
  reasoning?: string;
}

interface AgentMemory {
  modelId?: string;
  reasoning?: string;
}

function readFavorites(): FavoriteItem[] {
  try {
    const raw = localStorage.getItem(FAVORITES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function readAgentMemory(): Record<string, AgentMemory> {
  try {
    const raw = localStorage.getItem(MEMORY_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, AgentMemory>) : {};
  } catch {
    return {};
  }
}

export interface AgentModelPickerProps {
  agentId: string;
  modelId: string;
  reasoning?: string;
  onSelect: (next: { agentId: string; modelId: string; reasoning?: string }) => void;
  align?: 'start' | 'end';
  disabled?: boolean;
  compact?: boolean;
  isZh?: boolean;
}

export const AgentModelPicker: React.FC<AgentModelPickerProps> = ({
  agentId,
  modelId,
  reasoning,
  onSelect,
  align = 'end',
  disabled = false,
  compact = false,
  isZh = true,
}) => {
  const localAgents = useAppStore((s) => s.localAgents);
  const locale = useAppStore((s) => s.locale);
  const { textModels } = useAgentTextModels('opentv-native');
  const unavailable = useMemo(() => new Set(textModels.filter(m => !isModelAvailable(m)).map(m => m.id)), [textModels]);
  const refreshAgents = useAppStore((s) => s.refreshAgents);
  const inspectLocalAgent = useAppStore((s) => s.inspectLocalAgent);

  const canonicalAgentId =
    !agentId || agentId === 'builtin' || agentId === 'native' ? 'opentv-native' : agentId;
  const [open, setOpen] = useState(false);
  const [browsingAgentId, setBrowsingAgentId] = useState(canonicalAgentId);
  const [search, setSearch] = useState('');
  const [showAllAgents, setShowAllAgents] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [favorites, setFavorites] = useState<FavoriteItem[]>(() => readFavorites());
  const [memory, setMemory] = useState<Record<string, AgentMemory>>(() => readAgentMemory());
  const [popoverStyle, setPopoverStyle] = useState<React.CSSProperties>({});
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const updatePopoverPosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(620, vw - 24);
    const desiredHeight = 360;
    const spaceAbove = rect.top - 12;
    const spaceBelow = vh - rect.bottom - 12;
    const openBelow = spaceAbove < 240 && spaceBelow > spaceAbove;
    const height = Math.min(desiredHeight, Math.max(220, openBelow ? spaceBelow : spaceAbove));

    let left = align === 'end' ? rect.right - width : rect.left;
    if (left + width > vw - 12) left = vw - 12 - width;
    if (left < 12) left = 12;

    if (openBelow) {
      setPopoverStyle({
        position: 'fixed',
        top: Math.round(rect.bottom + 6),
        left: Math.round(left),
        width: Math.round(width),
        height: Math.round(height),
      });
    } else {
      setPopoverStyle({
        position: 'fixed',
        bottom: Math.round(vh - rect.top + 6),
        left: Math.round(left),
        width: Math.round(width),
        height: Math.round(height),
      });
    }
  }, [align]);

  useEffect(() => {
    if (canonicalAgentId) setBrowsingAgentId(canonicalAgentId);
  }, [canonicalAgentId]);

  useEffect(() => {
    if (!open) return;
    updatePopoverPosition();
    void refreshAgents();
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (rootRef.current?.contains(target) || popoverRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', updatePopoverPosition);
    window.addEventListener('scroll', updatePopoverPosition, true);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', updatePopoverPosition);
      window.removeEventListener('scroll', updatePopoverPosition, true);
    };
  }, [open, updatePopoverPosition, refreshAgents]);

  const nativeEntry: LocalAgentInfo = useMemo(() => {
    const items: AgentModelOption[] = textModels.map((m) => ({
      id: m.id,
      label: m.displayName || m.name,
      source: 'alias',
    }));
    return {
      id: 'opentv-native',
      label: tx('OpenTV 智能导演', 'OpenTV Native'),
      bin: 'builtin',
      installed: true,
      builtin: true,
      supportsMcp: true,
      auth: 'ready',
      models: items.map((i) => i.id),
      modelItems: items,
      description: tx('内置原生视频导演引擎，直接操控画布节点、故事资产库与 FFmpeg 剪辑', 'Built-in director engine with native canvas, story bible, and FFmpeg tools'),
    };
  }, [textModels, isZh, locale]);

  const allAgents = useMemo(() => {
    const list = [nativeEntry, ...localAgents.filter((a) => a.id !== 'opentv-native')];
    return list;
  }, [nativeEntry, localAgents]);

  const visibleAgents = useMemo(() => {
    return allAgents.filter((a) => showAllAgents || a.installed);
  }, [allAgents, showAllAgents]);

  const activeAgent = allAgents.find((a) => a.id === canonicalAgentId) ?? nativeEntry;
  const browsingAgent = allAgents.find((a) => a.id === browsingAgentId) ?? activeAgent;

  const modelItems = useMemo(() => {
    const items = getAgentModelItems(browsingAgent);
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (item) => item.label.toLowerCase().includes(q) || item.id.toLowerCase().includes(q),
    );
  }, [browsingAgent, search]);

  useEffect(() => {
    if (!open || search) return;
    const frame = requestAnimationFrame(() => {
      popoverRef.current?.querySelector('.otv-picker-model-row.is-active')?.scrollIntoView({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [open, modelItems, modelId, search]);

  const currentModelForBrowse = useMemo(() => {
    if (browsingAgent.id === agentId && modelId) {
      return modelItems.find((i) => i.id === modelId) ?? { id: modelId, label: modelId, source: 'cli' as const };
    }
    const remembered = memory[browsingAgent.id]?.modelId;
    const allItems = getAgentModelItems(browsingAgent);
    return (
      allItems.find((i) => i.id === remembered) ??
      allItems[0] ?? { id: 'default', label: tx('默认模型', 'Default'), source: 'alias' as const }
    );
  }, [browsingAgent, agentId, modelId, modelItems, memory, isZh, locale]);

  const reasoningChoices: string[] = useMemo(() => {
    const item = getAgentModelItems(browsingAgent).find((i) => i.id === currentModelForBrowse.id);
    if (item?.reasoning?.length) return item.reasoning;
    return [];
  }, [browsingAgent, currentModelForBrowse]);

  const saveSelection = (nextAgentId: string, nextModelId: string, nextReasoning?: string) => {
    const targetAgent = allAgents.find((a) => a.id === nextAgentId);
    const targetItem = getAgentModelItems(targetAgent).find((m) => m.id === nextModelId);
    if (!targetAgent?.installed || (nextAgentId === 'opentv-native' && (!targetItem || unavailable.has(nextModelId)))) return;
    const supported = targetItem?.reasoning;
    const resolvedReasoning =
      matchSupportedReasoning(supported, nextReasoning) ??
      matchSupportedReasoning(supported, memory[nextAgentId]?.reasoning) ??
      supported?.[0];

    const nextMem = {
      ...memory,
      [nextAgentId]: { modelId: nextModelId, ...(resolvedReasoning ? { reasoning: resolvedReasoning } : {}) },
    };
    setMemory(nextMem);
    try {
      localStorage.setItem(MEMORY_KEY, JSON.stringify(nextMem));
    } catch {
      // ignore
    }
    onSelect({
      agentId: nextAgentId,
      modelId: nextModelId,
      ...(resolvedReasoning ? { reasoning: resolvedReasoning } : {}),
    });
  };

  const toggleFavorite = (e: React.MouseEvent, targetAgentId: string, targetModelId: string) => {
    e.stopPropagation();
    const exists = favorites.some((f) => f.agentId === targetAgentId && f.modelId === targetModelId);
    const next = exists
      ? favorites.filter((f) => !(f.agentId === targetAgentId && f.modelId === targetModelId))
      : [{ agentId: targetAgentId, modelId: targetModelId, reasoning }, ...favorites].slice(0, 10);
    setFavorites(next);
    try {
      localStorage.setItem(FAVORITES_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      if (browsingAgent.id !== 'opentv-native') {
        await inspectLocalAgent(browsingAgent.id);
      } else {
        await refreshAgents(true);
      }
    } finally {
      setRefreshing(false);
    }
  };

  const activeModelObj = getAgentModelItems(activeAgent).find((m) => m.id === modelId);
  const triggerModelLabel = activeModelObj?.label || modelId || (tx('暂无可用模型', 'No models available'));
  const visibleFavorites = favorites.flatMap(fav => {
    const ag = allAgents.find(a => a.id === fav.agentId);
    if (!ag?.installed || (ag.id === 'opentv-native' && unavailable.has(fav.modelId))) return [];
    const item = getAgentModelItems(ag).find(m => m.id === fav.modelId);
    return item ? [{ fav, ag, item }] : [];
  });

  return (
    <div ref={rootRef} className={`otv-picker-root ${compact ? 'is-compact' : ''}`}>
      <Button variant="plain"
        ref={triggerRef}
        type="button"
        className="otv-picker-trigger"
        data-value={modelId}
        disabled={disabled}
        onClick={() => {
          setSearch('');
          setBrowsingAgentId(canonicalAgentId);
          setOpen((o) => !o);
        }}
        title={`${activeAgent.label} · ${triggerModelLabel}`}
      >
        <Bot size={13} className="otv-picker-icon" />
        <span className="otv-picker-agent-name">{activeAgent.label}</span>
        <span className="otv-picker-sep">·</span>
        <span className="otv-picker-model-name otv-truncate">{triggerModelLabel}</span>
        {reasoning && reasoning !== 'default' && (
          <span className="otv-picker-effort-badge">{formatReasoningLabel(reasoning, isZh)}</span>
        )}
        <ChevronDown size={12} className="otv-picker-chevron" />
      </Button>

      {open &&
        createPortal(
          <div ref={popoverRef} className={`otv-picker-popover align-${align}`} style={popoverStyle}>
          {/* Column 1: Favorites + Agents */}
          <div className="otv-picker-col otv-picker-col-agents">
            {visibleFavorites.length > 0 && (
              <div className="otv-picker-section">
                <div className="otv-picker-section-label">
                  <Star size={11} />
                  <span>{tx('收藏常用', 'Favorites')}</span>
                </div>
                {visibleFavorites.map(({ fav, ag, item }) => {
                  const isActive = agentId === fav.agentId && modelId === fav.modelId;
                  return (
                    <Button variant="plain"
                      key={`${fav.agentId}:${fav.modelId}`}
                      type="button"
                      className={`otv-picker-row ${isActive ? 'is-active' : ''}`}
                      onClick={() => {
                        saveSelection(fav.agentId, fav.modelId, fav.reasoning);
                        setOpen(false);
                      }}
                    >
                      <span className="otv-truncate">
                        {ag.label} · {item.label || fav.modelId}
                      </span>
                      {isActive && <Check size={12} />}
                    </Button>
                  );
                })}
              </div>
            )}

            <div className="otv-picker-section">
              <div className="otv-picker-section-label">
                <Cpu size={11} />
                <span>{tx('选择引擎', 'Engines')}</span>
              </div>
              <div className="otv-picker-scroll">
                {visibleAgents.map((ag) => {
                  const selected = browsingAgent.id === ag.id;
                  const statusClass = !ag.installed
                    ? 'is-missing'
                    : ag.auth === 'missing'
                      ? 'is-warn'
                      : 'is-ready';
                  return (
                    <Button variant="plain"
                      key={ag.id}
                      data-agent={ag.id}
                      type="button"
                      className={`otv-picker-agent-item ${selected ? 'is-selected' : ''} ${!ag.installed ? 'is-uninstalled' : ''}`}
                      onClick={() => { setSearch(''); setBrowsingAgentId(ag.id); }}
                    >
                      <span className={`otv-picker-dot ${statusClass}`} />
                      <span className="otv-truncate">{ag.label}</span>
                      {agentId === ag.id && <Check size={12} className="otv-picker-check" />}
                    </Button>
                  );
                })}
              </div>
              <Button variant="plain"
                type="button"
                className="otv-picker-show-all-btn"
                onClick={() => setShowAllAgents((s) => !s)}
              >
                <ChevronRight size={12} style={{ transform: showAllAgents ? 'rotate(90deg)' : undefined }} />
                <span>
                  {showAllAgents
                    ? tx('仅显示已安装', 'Installed only')
                    : tx('显示全部 ({0})', 'Show all ({0})', [allAgents.length])}
                </span>
              </Button>
            </div>
          </div>

          {/* Column 2: Search + Models + Capability banner */}
          <div className="otv-picker-col otv-picker-col-models">
            <div className="otv-picker-search-wrap">
              <Search size={13} />
              <input
                type="text"
                autoFocus
                data-panel-search-input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={tx('搜索模型...', 'Search models...')}
              />
              <Button variant="plain"
                type="button"
                className="otv-picker-refresh-btn"
                onClick={handleRefresh}
                title={tx('探测最新模型与登录状态', 'Inspect models & auth')}
              >
                <RefreshCw size={12} className={refreshing ? 'otv-spin' : ''} />
              </Button>
            </div>

            <div className="otv-picker-cap-banner">
              <span className="otv-picker-cap-badge">
                <Wrench size={11} />
                <span>
                  {agentSupportsOpenTvTools(browsingAgent)
                    ? tx('支持 OpenTV 画布工具', 'OpenTV tools')
                    : tx('纯对话 CLI', 'Chat CLI')}
                </span>
              </span>
              {!browsingAgent.installed ? (
                <span className="otv-picker-cap-note is-warn">
                  {tx('未安装 · 请先安装 CLI', 'Not installed')}
                </span>
              ) : browsingAgent.auth === 'missing' ? (
                <span className="otv-picker-cap-note is-warn">
                  {browsingAgent.loginHint || (tx('需要登录授权', 'Sign-in required'))}
                </span>
              ) : browsingAgent.version ? (
                <span className="otv-picker-cap-note">{browsingAgent.version}</span>
              ) : null}
            </div>

            <div className="otv-picker-scroll otv-picker-models-list">
              {modelItems.length === 0 ? (
                <div className="otv-picker-empty">
                  {search
                    ? (tx('没有匹配的模型', 'No matching models'))
                    : (tx('暂无可用模型', 'No models available'))}
                </div>
              ) : (
                modelItems.map((item) => {
                  const restricted = browsingAgent.id === 'opentv-native' && unavailable.has(item.id);
                  const isCurrent = agentId === browsingAgent.id && modelId === item.id;
                  const isFav = favorites.some(
                    (f) => f.agentId === browsingAgent.id && f.modelId === item.id,
                  );
                  return (
                    <div
                      key={item.id}
                      className={`otv-picker-model-row ${isCurrent ? 'is-active' : ''}`}
                    >
                      <Button variant="plain"
                        type="button"
                        data-model={item.id}
                        disabled={!browsingAgent.installed || restricted}
                        className="otv-picker-model-select"
                        onClick={() => {
                          saveSelection(browsingAgent.id, item.id, reasoning);
                          if (!item.reasoning?.length) {
                            setOpen(false);
                          }
                        }}
                      >
                        <span className="otv-picker-model-label otv-truncate">{item.label}{restricted && (tx(' · 不可用', ' · Unavailable'))}</span>
                        {item.id !== item.label && (
                          <span className="otv-picker-model-id otv-truncate">{item.id}</span>
                        )}
                      </Button>
                      <Button variant="plain"
                        type="button"
                        disabled={!browsingAgent.installed || restricted}
                        className={`otv-picker-star-btn ${isFav ? 'is-fav' : ''}`}
                        onClick={(e) => toggleFavorite(e, browsingAgent.id, item.id)}
                        title={tx('收藏', 'Favorite')}
                      >
                        <Star size={12} />
                      </Button>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Column 3: Thinking / Reasoning effort */}
          {reasoningChoices.length > 0 && (
            <div className="otv-picker-col otv-picker-col-effort">
              <div className="otv-picker-section-label">
                <Sparkles size={11} />
                <span>{tx('思考深度', 'Thinking')}</span>
              </div>
              <div className="otv-picker-scroll">
                {reasoningChoices.map((level: string) => {
                  const activeLevel =
                    (agentId === browsingAgent.id ? reasoning : memory[browsingAgent.id]?.reasoning) ??
                    reasoningChoices[0];
                  const isSel = activeLevel === level;
                  return (
                    <Button variant="plain"
                      key={level}
                      type="button"
                      disabled={!browsingAgent.installed}
                      className={`otv-picker-row ${isSel ? 'is-active' : ''}`}
                      onClick={() => {
                        saveSelection(browsingAgent.id, currentModelForBrowse.id, level);
                        setOpen(false);
                      }}
                    >
                      <span>{formatReasoningLabel(level, isZh)}</span>
                      {isSel && <Check size={12} />}
                    </Button>
                  );
                })}
              </div>
            </div>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
};
