import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AtSign,
  Bot,
  ChevronDown,
  Download,
  ExternalLink,
  FileCode2,
  Film,
  Layers,
  Minimize2,
  PanelRightClose,
  Play,
  Plus,
  Send,
  ShieldCheck,
  Slash,
  Sparkles,
  Square,
  Trash2,
  User,
  Wand2,
  X,
} from 'lucide-react';
import type {
  AgentChoiceCardResponse,
  AgentFollowUpMode,
  AgentPermissionMode,
} from '@shared/agent-types';
import { summarizeAgentSession } from '@shared/agent-utils';
import type { AgentExecutionMode, AgentSession, MentionItem } from '@shared/types';
import { api } from '@/api/client';
import { useAgentTextModels, useAppStore } from '@/store/useAppStore';
import { AgentModelPicker } from './AgentModelPicker';
import { ExecutionTimeline } from './ExecutionTimeline';
import { FilePreviewModal } from './FilePreviewModal';
import { SessionDrawer } from './SessionDrawer';
import { useReadTaskResults } from './useReadTaskResults';
import './agent-panel.css';
import { Button } from 'open-design-ui/button';
import { tx } from '@/i18n/runtime';

type MentionTab = 'node' | 'entity' | 'model' | 'file';

const EMPTY_SESSIONS: AgentSession[] = [];

export const AgentPanel: React.FC = () => {
  const locale = useAppStore((s) => s.locale);
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const projects = useAppStore((s) => s.projects);
  const canvas = useAppStore((s) => s.getActiveCanvas());
  const models = useAppStore((s) => s.models);
  const sessions = useAppStore((s) => (activeProjectId ? s.sessions[activeProjectId] ?? EMPTY_SESSIONS : EMPTY_SESSIONS));
  const activeSessionId = useAppStore((s) =>
    activeProjectId ? s.activeSessionId[activeProjectId] ?? '' : '',
  );
  const selectedNodeIds = useAppStore((s) => s.selectedNodeIds);
  const agentDock = useAppStore((s) => s.agentDock);
  const setAgentDock = useAppStore((s) => s.setAgentDock);
  const userSettings = useAppStore((s) => s.userSettings);
  const agentTasks = useAppStore((s) => s.agentTasks);

  const loadSessions = useAppStore((s) => s.loadSessions);
  const createSession = useAppStore((s) => s.createSession);
  const updateAgentSession = useAppStore((s) => s.updateAgentSession);
  const startAgentTurn = useAppStore((s) => s.startAgentTurn);
  const pushToast = useAppStore((s) => s.pushToast);
  const stopAgentSession = useAppStore((s) => s.stopAgentSession);
  const updateQueuedAgentMessage = useAppStore((s) => s.updateQueuedAgentMessage);
  const deleteQueuedAgentMessage = useAppStore((s) => s.deleteQueuedAgentMessage);
  const sendQueuedAgentMessageNow = useAppStore((s) => s.sendQueuedAgentMessageNow);
  const compactAgentSession = useAppStore((s) => s.compactAgentSession);

  const isZh = locale === 'zh-CN';
  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;

  const activeSession = useMemo(() => {
    if (!sessions.length) return null;
    return sessions.find((s) => s.id === activeSessionId) ?? sessions[0];
  }, [sessions, activeSessionId]);

  const { markRead, isUnread } = useReadTaskResults();

  const [input, setInput] = useState('');
  const [mentions, setMentions] = useState<MentionItem[]>([]);
  const [mentionOpen, setMentionOpen] = useState(false);
  const [mentionTab, setMentionTab] = useState<MentionTab>('node');
  const [slashOpen, setSlashOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [followUpMode, setFollowUpMode] = useState<AgentFollowUpMode>('queue');
  const [editingQueueId, setEditingQueueId] = useState<string | null>(null);
  const [editingQueueText, setEditingQueueText] = useState('');

  // Draft agent/model/reasoning before a session exists
  const rawDefId = userSettings.defaultAgent?.agentId;
  const defaultAgentId =
    !rawDefId || rawDefId === 'builtin' || rawDefId === 'native' ? 'opentv-native' : rawDefId;
  const defaultReasoning = userSettings.defaultAgent?.reasoning;

  const rawActiveId = activeSession?.agentId ?? defaultAgentId;
  const currentAgentId =
    rawActiveId === 'builtin' || rawActiveId === 'native' ? 'opentv-native' : rawActiveId;
  const { selectedModelId: currentModelId } = useAgentTextModels(
    currentAgentId, activeSession?.modelId ?? userSettings.defaultAgent?.modelId,
  );
  const currentReasoning = activeSession?.reasoning ?? defaultReasoning;
  const currentMode: AgentExecutionMode = activeSession?.mode ?? 'auto';
  const currentPermissionMode: AgentPermissionMode = activeSession?.permissionMode ?? 'auto';

  const streamEndRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (activeProjectId) {
      void loadSessions(activeProjectId);
    }
  }, [activeProjectId, loadSessions]);

  // Mark active session completed turn as read when viewed
  useEffect(() => {
    if (
      activeSession &&
      agentDock !== 'closed' &&
      activeSession.state !== 'running' &&
      activeSession.lastTurnId
    ) {
      markRead(activeSession.id, activeSession.lastTurnId);
    }
  }, [activeSession, agentDock, markRead]);

  // Auto-scroll when messages or turn activity updates
  useEffect(() => {
    streamEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [
    activeSession?.messages.length,
    activeSession?.turnActivity?.phase,
    activeSession?.state,
  ]);

  // Dismiss mention/slash popovers on outside click or Escape
  useEffect(() => {
    if (!mentionOpen && !slashOpen && !drawerOpen) return;
    const onDown = (e: MouseEvent) => {
      if (composerRef.current && !composerRef.current.contains(e.target as Node)) {
        setMentionOpen(false);
        setSlashOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMentionOpen(false);
        setSlashOpen(false);
        setDrawerOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [mentionOpen, slashOpen, drawerOpen]);

  const unreadCount = useMemo(() => {
    const curProjectTasks = sessions.map((s) => summarizeAgentSession(s, activeProject?.name));
    const allMap = new Map<string, ReturnType<typeof summarizeAgentSession>>();
    for (const t of agentTasks) allMap.set(t.id, t);
    for (const t of curProjectTasks) allMap.set(t.id, t);
    let count = 0;
    for (const t of allMap.values()) {
      if (isUnread(t)) count += 1;
    }
    return count;
  }, [sessions, agentTasks, activeProject?.name, isUnread]);

  const mentionCandidates = useMemo<Record<MentionTab, MentionItem[]>>(() => {
    const nodes = (canvas?.nodes ?? []).map<MentionItem>((n) => ({
      kind: 'node',
      id: n.id,
      label: n.data.label,
      sublabel: n.type,
      value: `@node:${n.id}`,
      nodeType: n.type,
    }));

    const entities = (activeProject?.entities ?? []).map<MentionItem>((e) => ({
      kind: 'entity',
      id: e.id,
      label: e.name,
      sublabel: e.kind,
      value: `@entity:${e.id}`,
    }));

    const topModels = models.slice(0, 20).map<MentionItem>((m) => ({
      kind: 'model',
      id: m.id,
      label: m.displayName,
      sublabel: `${m.modality} · ${m.priceLabel || m.costTier}`,
      value: `@model:${m.id}`,
      modality: m.modality,
    }));

    const fileList: MentionItem[] = [
      {
        kind: 'file',
        id: 'project.json',
        label: 'project.json',
        sublabel: tx('项目配置与设定集', 'Project metadata'),
        value: 'project.json',
        relativePath: 'project.json',
      },
    ];
    for (const c of activeProject?.canvases ?? []) {
      fileList.push({
        kind: 'file',
        id: c.file,
        label: c.name || c.file,
        sublabel: c.file,
        value: c.file,
        relativePath: c.file,
      });
    }

    return { node: nodes, entity: entities, model: topModels, file: fileList };
  }, [canvas?.nodes, activeProject, models, locale]);

  const slashCommands = useMemo(
    () => [
      {
        cmd: '/plan',
        label: tx('/plan 切换方案规划模式', '/plan Switch to Plan mode'),
        action: 'mode:plan',
      },
      {
        cmd: '/compact',
        label: tx('/compact 压缩当前会话上下文', '/compact Summarize & compact context'),
        action: 'compact',
      },
      {
        cmd: '/export',
        label: tx('/export 导出 Markdown 剧本与记录', '/export Download Markdown transcript'),
        action: 'export',
      },
      {
        cmd: '/story',
        label: tx('/story 创建古风短剧分镜工作流', '/story Create short-drama workflow'),
        text: tx('为我策划一部 4 个镜头的古风短剧分镜，抽取主角与场景设定并搭建完整画布。', 'Plan a 4-shot drama storyboard, extract character/scene entities, and build the canvas workflow.'),
      },
      {
        cmd: '/storyboard',
        label: tx('/storyboard 根据画布节点生成动态分镜', '/storyboard Build visual storyboard from nodes'),
        text: tx('检查当前画布节点与人物设定，补全缺失分镜生图、生视频和配音剪辑链路。', 'Inspect existing canvas nodes and characters, then wire missing image, video, audio, and editor nodes.'),
      },
    ],
    [locale],
  );

  const ensureSession = async () => {
    if (!activeProjectId) return null;
    if (activeSession) return activeSession;
    return createSession(activeProjectId, {
      agentId: defaultAgentId,
      modelId: currentModelId,
      reasoning: defaultReasoning,
      mode: 'auto',
    });
  };

  const handleModelPickerSelect = async (next: {
    agentId: string;
    modelId: string;
    reasoning?: string;
  }) => {
    if (activeProjectId && activeSession) {
      await updateAgentSession(activeProjectId, activeSession.id, {
        agentId: next.agentId,
        modelId: next.modelId,
        reasoning: next.reasoning ?? '',
      });
    } else if (activeProjectId) {
      await createSession(activeProjectId, {
        agentId: next.agentId,
        modelId: next.modelId,
        reasoning: next.reasoning,
        mode: currentMode,
        permissionMode: currentPermissionMode,
      });
    }
  };

  const handleSendText = async (
    textToSend: string,
    extra?: {
      clearInput?: boolean;
      choiceCardResponse?: AgentChoiceCardResponse;
    },
  ) => {
    const trimmed = textToSend.trim();
    if (!trimmed || !activeProjectId) return;
    if (!currentModelId) {
      pushToast(tx('暂无可用模型，请在设置中检查模型配置。', 'No models available. Check model settings.'), 'warning');
      return;
    }
    const sess = await ensureSession();
    if (!sess) return;

    const currentMentions = extra?.clearInput !== false ? mentions : [];
    if (extra?.clearInput !== false) {
      setInput('');
      setMentions([]);
      setMentionOpen(false);
      setSlashOpen(false);
    }

    await startAgentTurn(activeProjectId, sess.id, {
      content: trimmed,
      agentId: currentAgentId,
      modelId: currentModelId,
      reasoning: currentReasoning,
      mode: currentMode,
      permissionMode: currentPermissionMode,
      followUpMode,
      mentions: currentMentions,
      selectedNodeIds,
      choiceCardResponse: extra?.choiceCardResponse,
    });
  };

  const addMention = (item: MentionItem) => {
    if (!mentions.some((m) => m.kind === item.kind && m.id === item.id)) {
      setMentions((prev) => [...prev, item]);
    }
    const token = item.kind === 'file' ? `@file:${item.label} ` : `${item.value} `;
    setInput((prev) => (prev.endsWith('@') ? `${prev.slice(0, -1)}${token}` : `${prev}${prev ? ' ' : ''}${token}`));
    setMentionOpen(false);
  };

  const applySlashCommand = async (cmd: (typeof slashCommands)[number]) => {
    setSlashOpen(false);
    if (cmd.action === 'mode:plan' && activeProjectId && activeSession) {
      await updateAgentSession(activeProjectId, activeSession.id, { mode: 'plan' });
      setInput('');
      return;
    }
    if (cmd.action === 'compact' && activeProjectId && activeSession) {
      await compactAgentSession(activeProjectId, activeSession.id);
      setInput('');
      return;
    }
    if (cmd.action === 'export' && activeProjectId && activeSession) {
      window.open(api.getAgentSessionExportUrl(activeProjectId, activeSession.id), '_blank');
      setInput('');
      return;
    }
    if (cmd.text) {
      setInput(cmd.text);
    }
  };

  if (!activeProjectId) return null;

  if (agentDock === 'closed') {
    return (
      <Button
        variant="primary"
        size="sm"
        type="button"
        className="otv-agent-reopen-pill"
        onClick={() => setAgentDock('sidebar')}
        title={tx('打开 Agent 导演助手', 'Open Super Agent')}
      >
        <Sparkles size={15} />
        <span>Agent</span>
        {unreadCount > 0 && <span className="otv-unread-badge">{unreadCount}</span>}
      </Button>
    );
  }

  const isRunning = activeSession?.state === 'running';
  const queuedMessages = activeSession?.queuedMessages ?? [];
  const panelClass = agentDock === 'floating' ? 'otv-agent-floating' : 'otv-agent-sidebar';

  const starterPrompts = [
    {
      icon: <Film size={14} />,
      title: tx('古风奇幻短片工作流', 'Short Drama Workflow'),
      prompt: tx(
        '策划一个 16:9 赛博古风短片《赛博长安》，生成剧本、人物设定、分镜首帧图、5秒视频及配音剪辑节点。',
        'Plan a 16:9 cyberpunk ancient drama workflow with script, character bible, storyboard keyframes, video clips, and voiceover.',
      ),
    },
    {
      icon: <User size={14} />,
      title: tx('抽离并锁定角色资产', 'Save Character & Scene Sheets'),
      prompt: tx(
        '分析当前项目中的人物与场景，提取核心视觉描述为角色与场景设定卡，确保多镜头一致。',
        'Review the project and create reusable character and scene cards for consistent shot generation.',
      ),
    },
    {
      icon: <Wand2 size={14} />,
      title: tx('智能补全并运行画布', 'Complete & Run Workflow'),
      prompt: tx(
        '检查当前画布缺失的下游节点与提示词，补全连线并在确认方案后启动工作流。',
        'Inspect current nodes, connect missing media pipelines, and propose next steps.',
      ),
    },
  ];

  return (
    <aside className={panelClass} aria-label="OpenTV Agent">
      {/* Header */}
      <div className="otv-agent-header">
        <div className="otv-agent-header-row">
          <Button variant="plain"
            type="button"
            className="otv-session-trigger-btn"
            onClick={() => setDrawerOpen((v) => !v)}
            title={tx('切换会话 / 查看全部任务', 'Switch session / All tasks')}
          >
            {isRunning ? (
              <span className="otv-state-dot is-running" />
            ) : unreadCount > 0 ? (
              <span className="otv-unread-badge">{unreadCount}</span>
            ) : (
              <Bot size={13} className="otv-picker-icon" />
            )}
            <span className="otv-truncate">
              {activeSession?.title || (tx('新导演对话', 'New Session'))}
            </span>
            <ChevronDown size={12} />
          </Button>

          <div className="otv-session-head-btns">
            <Button variant="plain"
              type="button"
              className="otv-icon-action"
              onClick={() =>
                void createSession(activeProjectId, {
                  agentId: currentAgentId,
                  modelId: currentModelId,
                  reasoning: currentReasoning,
                  mode: currentMode,
                })
              }
              title={tx('新建会话', 'New session')}
            >
              <Plus size={14} />
            </Button>
            {activeSession && activeSession.messages.length > 0 && (
              <>
                <Button variant="plain"
                  type="button"
                  className="otv-icon-action"
                  onClick={() => void compactAgentSession(activeProjectId, activeSession.id)}
                  title={tx('压缩上下文', 'Compact context')}
                >
                  <Minimize2 size={13} />
                </Button>
                <a
                  className="otv-icon-action"
                  href={api.getAgentSessionExportUrl(activeProjectId, activeSession.id)}
                  download={`session-${activeSession.id}.md`}
                  title={tx('导出 Markdown', 'Export Markdown')}
                >
                  <Download size={13} />
                </a>
              </>
            )}
            <Button variant="plain"
              type="button"
              className="otv-icon-action"
              onClick={() => setAgentDock(agentDock === 'floating' ? 'sidebar' : 'floating')}
              title={agentDock === 'floating' ? (tx('停靠右侧栏', 'Dock Sidebar')) : tx('浮动窗口', 'Float Window')}
            >
              <ExternalLink size={13} />
            </Button>
            <Button variant="plain"
              type="button"
              className="otv-icon-action"
              onClick={() => setAgentDock('closed')}
              title={tx('收起面板', 'Collapse')}
            >
              <PanelRightClose size={14} />
            </Button>
          </div>
        </div>

        <SessionDrawer
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          activeProjectId={activeProjectId}
          activeSessionId={activeSession?.id || ''}
          isZh={isZh}
          isUnread={isUnread}
        />
      </div>

      {/* Main timeline or empty state */}
      <div className="otv-agent-stream">
        {!activeSession || activeSession.messages.length === 0 ? (
          <div className="otv-agent-empty">
            <div className="otv-agent-hero-icon">
              <Sparkles size={20} />
            </div>
            <div style={{ fontSize: 'var(--od-text-md)', fontWeight: 600, color: 'var(--otv-text-1)' }}>
              {tx('OpenTV Super Agent 导演台', 'OpenTV Super Agent')}
            </div>
            <div style={{ fontSize: 'var(--od-text-sm)', color: 'var(--otv-text-2)', lineHeight: 1.5 }}>
              {tx('可调用本地 CLI 与原生工作流工具：剧本策划、@人物资产锁定、节点搭建与成片合成。', 'Orchestrates canvas DAGs, @character bible entities, and local CLIs.')}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-6)', width: '100%', marginTop: 'var(--od-space-6)' }}>
              {starterPrompts.map((p, idx) => (
                <Button variant="plain"
                  key={idx}
                  type="button"
                  className="otv-agent-prompt-card"
                  onClick={() => void handleSendText(p.prompt, { clearInput: false })}
                >
                  <span style={{ color: 'var(--otv-accent-text)', marginTop: 'var(--od-space-2)' }}>{p.icon}</span>
                  <div>
                    <div style={{ fontSize: 'var(--od-text-sm)', fontWeight: 600, color: 'var(--otv-text-1)' }}>
                      {p.title}
                    </div>
                    <div style={{ fontSize: 'var(--od-text-xs)', color: 'var(--otv-text-3)', marginTop: 'var(--od-space-2)' }}>
                      {p.prompt}
                    </div>
                  </div>
                </Button>
              ))}
            </div>
          </div>
        ) : (
          <ExecutionTimeline
            session={activeSession}
            isZh={isZh}
            onChoiceSubmit={(summaryText, choiceCardResponse) =>
              void handleSendText(summaryText, { clearInput: false, choiceCardResponse })
            }
            onContinueTurn={(promptText) =>
              void handleSendText(promptText, { clearInput: false })
            }
          />
        )}
        <div ref={streamEndRef} />
      </div>

      {/* Composer */}
      <div ref={composerRef} className="otv-agent-composer">
        {/* Queued follow-ups tray */}
        {(queuedMessages.length > 0 || isRunning) && activeSession && (
          <div className="otv-queue-tray">
            <div className="otv-queue-header">
              <span>
                {queuedMessages.length > 0
                  ? tx('排队跟进消息 ({0})', 'Queued ({0})', [queuedMessages.length])
                  : tx('运行中追加消息策略', 'Follow-up while running')}
              </span>
              <div className="otv-queue-mode-toggle">
                <Button variant="plain"
                  type="button"
                  className={`otv-scope-tab ${followUpMode === 'steer' ? 'is-active' : ''}`}
                  onClick={() => setFollowUpMode('steer')}
                >
                  {tx('即时插话', 'Steer')}
                </Button>
                <Button variant="plain"
                  type="button"
                  className={`otv-scope-tab ${followUpMode === 'queue' ? 'is-active' : ''}`}
                  onClick={() => setFollowUpMode('queue')}
                >
                  {tx('排队等待', 'Queue')}
                </Button>
              </div>
            </div>

            {queuedMessages.map((q) => (
              <div key={q.id} className="otv-queue-item">
                {editingQueueId === q.id ? (
                  <input
                    type="text"
                    className="otv-session-rename-input"
                    value={editingQueueText}
                    autoFocus
                    onChange={(e) => setEditingQueueText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        void updateQueuedAgentMessage(activeProjectId, activeSession.id, q.id, editingQueueText);
                        setEditingQueueId(null);
                      }
                      if (e.key === 'Escape') setEditingQueueId(null);
                    }}
                    onBlur={() => {
                      void updateQueuedAgentMessage(activeProjectId, activeSession.id, q.id, editingQueueText);
                      setEditingQueueId(null);
                    }}
                  />
                ) : (
                  <span
                    className="otv-queue-text otv-truncate"
                    onClick={() => {
                      setEditingQueueId(q.id);
                      setEditingQueueText(q.content);
                    }}
                    title={q.content}
                  >
                    {q.content}
                  </span>
                )}
                <div className="otv-queue-actions">
                  <Button variant="plain"
                    type="button"
                    className="otv-icon-action"
                    onClick={() => void sendQueuedAgentMessageNow(activeProjectId, activeSession.id, q.id)}
                    title={tx('立即发送（打断当前步骤）', 'Send now')}
                  >
                    <Play size={11} />
                  </Button>
                  <Button variant="plain"
                    type="button"
                    className="otv-icon-action is-danger"
                    onClick={() => void deleteQueuedAgentMessage(activeProjectId, activeSession.id, q.id)}
                    title={tx('删除', 'Remove')}
                  >
                    <Trash2 size={11} />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* @ Mention popover */}
        {mentionOpen && (
          <div className="otv-mention-popover">
            <div className="otv-mention-tabs">
              {(
                [
                  { id: 'node', label: tx('节点', 'Nodes') },
                  { id: 'entity', label: tx('人物/场景', 'Characters') },
                  { id: 'model', label: tx('模型', 'Models') },
                  { id: 'file', label: tx('文件', 'Files') },
                ] as const
              ).map((tab) => (
                <Button variant="plain"
                  key={tab.id}
                  type="button"
                  className={`otv-mention-tab ${mentionTab === tab.id ? 'is-active' : ''}`}
                  onClick={() => setMentionTab(tab.id)}
                >
                  {tab.label}
                </Button>
              ))}
            </div>
            <div style={{ maxHeight: 200, overflowY: 'auto', padding: 'var(--od-space-4)' }}>
              {mentionCandidates[mentionTab].length === 0 ? (
                <div style={{ padding: 'var(--od-space-12)', fontSize: 'var(--od-text-xs)', color: 'var(--otv-text-3)', textAlign: 'center' }}>
                  {tx('暂无可引用项', 'No items')}
                </div>
              ) : (
                mentionCandidates[mentionTab].map((item) => (
                  <Button variant="plain"
                    key={`${item.kind}:${item.id}`}
                    type="button"
                    className="otv-picker-row"
                    style={{ width: '100%' }}
                    onClick={() => addMention(item)}
                  >
                    <span className="otv-truncate">{item.label}</span>
                    {item.sublabel && (
                      <span style={{ fontSize: 'var(--od-text-xs)', color: 'var(--otv-text-3)', flexShrink: 0 }}>
                        {item.sublabel}
                      </span>
                    )}
                  </Button>
                ))
              )}
            </div>
          </div>
        )}

        {/* Slash command popover */}
        {slashOpen && (
          <div className="otv-mention-popover" style={{ padding: 'var(--od-space-6)' }}>
            {slashCommands.map((cmd) => (
              <Button variant="plain"
                key={cmd.cmd}
                type="button"
                className="otv-picker-row"
                style={{ width: '100%' }}
                onClick={() => void applySlashCommand(cmd)}
              >
                <span className="otv-truncate">{cmd.label}</span>
              </Button>
            ))}
          </div>
        )}

        {/* Selected mentions + selected canvas nodes */}
        {(mentions.length > 0 || selectedNodeIds.length > 0) && (
          <div className="otv-agent-chips-row">
            {selectedNodeIds.length > 0 && (
              <span className="otv-user-mention-tag">
                <Layers size={10} style={{ marginRight: 'var(--od-space-2)', verticalAlign: 'middle' }} />
                {tx('已选中 {0} 个画布节点', '{0} nodes selected', [selectedNodeIds.length])}
              </span>
            )}
            {mentions.map((m) => (
              <span key={`${m.kind}:${m.id}`} className="otv-user-mention-tag">
                {m.kind === 'entity' ? (
                  <User size={10} style={{ marginRight: 'var(--od-space-2)', verticalAlign: 'middle' }} />
                ) : m.kind === 'file' ? (
                  <FileCode2 size={10} style={{ marginRight: 'var(--od-space-2)', verticalAlign: 'middle' }} />
                ) : null}
                <span>@{m.label}</span>
                <Button variant="plain"
                  type="button"
                  style={{ border: 0, background: 'transparent', color: 'inherit', marginLeft: 'var(--od-space-4)', cursor: 'pointer', padding: 0 }}
                  onClick={() => setMentions((prev) => prev.filter((x) => !(x.kind === m.kind && x.id === m.id)))}
                >
                  <X size={10} />
                </Button>
              </span>
            ))}
          </div>
        )}

        <div className="otv-agent-composer-box">
          <textarea
            rows={2}
            value={input}
            onChange={(e) => {
              const val = e.target.value;
              setInput(val);
              if (val.endsWith('@')) {
                setMentionOpen(true);
                setSlashOpen(false);
              } else if (val === '/') {
                setSlashOpen(true);
                setMentionOpen(false);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (input.trim()) {
                  void handleSendText(input);
                }
              }
            }}
            placeholder={
              tx('输入 @ 引用节点/人物/模型，/ 快捷指令，发送给导演 Agent...', 'Type @ for nodes/characters/models, / for commands...')
            }
          />

          <div className="otv-agent-composer-toolbar">
            <div className="otv-agent-composer-left">
              <Button variant="plain"
                type="button"
                className="otv-icon-action"
                onClick={() => {
                  setMentionOpen((v) => !v);
                  setSlashOpen(false);
                }}
                title={tx('引用 @节点 / @人物 / @模型', 'Mention @')}
              >
                <AtSign size={13} />
              </Button>
              <Button variant="plain"
                type="button"
                className="otv-icon-action"
                onClick={() => {
                  setSlashOpen((v) => !v);
                  setMentionOpen(false);
                }}
                title={tx('快捷指令 /', 'Slash commands')}
              >
                <Slash size={13} />
              </Button>
              <AgentModelPicker
                agentId={currentAgentId}
                modelId={currentModelId}
                reasoning={currentReasoning}
                align="end"
                compact
                isZh={isZh}
                onSelect={handleModelPickerSelect}
              />
            </div>

            <div className="otv-agent-composer-right">
              <select
                className="otv-composer-ctrl-select"
                value={currentMode}
                onChange={(e) => {
                  const nextMode = e.target.value as AgentExecutionMode;
                  if (activeProjectId && activeSession) {
                    void updateAgentSession(activeProjectId, activeSession.id, { mode: nextMode });
                  }
                }}
                title={tx('执行策略', 'Execution Mode')}
              >
                <option value="auto">{tx('自动', 'Auto')}</option>
                <option value="plan">{tx('规划', 'Plan')}</option>
                <option value="canvas-only">{tx('画布', 'Canvas')}</option>
              </select>

              <Button variant="plain"
                type="button"
                className={`otv-perm-toggle ${currentPermissionMode === 'on-request' ? 'is-ask' : ''}`}
                onClick={() => {
                  const nextPerm: AgentPermissionMode =
                    currentPermissionMode === 'on-request' ? 'auto' : 'on-request';
                  if (activeProjectId && activeSession) {
                    void updateAgentSession(activeProjectId, activeSession.id, {
                      permissionMode: nextPerm,
                    });
                  }
                }}
                title={
                  currentPermissionMode === 'on-request'
                    ? tx('关键写入前弹出确认', 'Ask before edits')
                    : tx('自动授权工具执行', 'Auto-approve tools')
                }
              >
                <ShieldCheck size={11} />
                <span>
                  {currentPermissionMode === 'on-request'
                    ? tx('确认', 'Ask')
                    : tx('直行', 'Auto')}
                </span>
              </Button>

              {isRunning && !input.trim() ? (
                <Button
                  variant="secondary"
                  size="xs"
                  type="button"
                  className="otv-turn-action"
                  onClick={() => activeSession && void stopAgentSession(activeProjectId, activeSession.id)}
                  title={tx('停止当前执行', 'Stop')}
                >
                  <Square size={12} />
                  <span>{tx('停止', 'Stop')}</span>
                </Button>
              ) : (
                <Button
                  variant="primary"
                  size="xs"
                  type="button"
                  className="otv-btn-primary otv-turn-action"
                  disabled={!input.trim() || !currentModelId}
                  onClick={() => void handleSendText(input)}
                >
                  <Send size={12} />
                  <span>{tx('发送', 'Send')}</span>
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>

      <FilePreviewModal isZh={isZh} />
    </aside>
  );
};
