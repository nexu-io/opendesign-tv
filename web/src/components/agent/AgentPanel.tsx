import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  AtSign,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  Cpu,
  Loader2,
  Maximize2,
  Minimize2,
  PanelRightClose,
  Plug,
  Plus,
  Send,
  Settings2,
  Slash,
  Sparkles,
  Upload,
  X,
  AlertCircle,
} from 'lucide-react';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { useNavigate } from 'react-router';
import type { AgentExecutionMode, AgentPluginId, AssetRef, MentionItem } from '@shared/types';
import { homeTabToPath } from '@/router/paths';
import { useAppStore } from '@/store/useAppStore';
import { trackUiClick } from '@/tracking/tracert';
import { SelectDropdown } from '../common/SelectDropdown';
import { PluginLogo } from '../home/PluginLogo';
import '../canvas/workspace-panels.css';

const AGENT_PLUGIN_OPTIONS: Array<{
  id: AgentPluginId;
  labelZh: string;
  labelEn: string;
  subZh: string;
  subEn: string;
}> = [
  {
    id: 'feishu-doc-importer',
    labelZh: '飞书',
    labelEn: 'Feishu',
    subZh: '文档 / Wiki / 多维表格 / 表格',
    subEn: 'Docs / Wiki / Bitable / Sheets',
  },
  {
    id: 'web-markdown-importer',
    labelZh: 'Markdown 剧本',
    labelEn: 'Markdown Script',
    subZh: '粘贴或本地 .md 剧本解析',
    subEn: 'Paste or local .md script parser',
  },
];

const QUICK_AGENT_PROMPTS_ZH: Array<{
  title: string;
  prompt: string;
  pluginId?: AgentPluginId;
  prefillOnly?: boolean;
}> = [
  {
    title: '读取飞书文档 / 分镜表并搭建画布',
    prompt: '请先读取下面这条飞书文档或分镜表链接，给我内容概况后再导入当前画布并拆解分镜：\n',
    pluginId: 'feishu-doc-importer',
    prefillOnly: true,
  },
  {
    title: '读本地剧本生成分镜',
    prompt: '请读取当前项目文件夹与画布上下文，帮我拆解成 3 个电影感 9:16 分镜节点并连接成完整工作流。',
  },
  {
    title: '漫剧角色与分镜生成',
    prompt: '为《赛博长安》国风赛博漫剧创建角色设定节点、3个关键帧（Nano Banana 3）与动态视频节点，并串连到剪辑器。',
  },
  {
    title: '用 H3/HappyWan 低成本生视频',
    prompt: '使用 @h3-developer ($0.015/s) 和 @happywan ($0.045/s) 1/10 成本视频模型构建两条高效生视频节点并运行测试。',
  },
];

const QUICK_AGENT_PROMPTS_EN: Array<{
  title: string;
  prompt: string;
  pluginId?: AgentPluginId;
  prefillOnly?: boolean;
}> = [
  {
    title: 'Read Feishu Doc / Storyboard table',
    prompt: 'Read this Feishu Doc, Wiki, Bitable, or Sheet link first, preview the overview, then import it into the canvas:\n',
    pluginId: 'feishu-doc-importer',
    prefillOnly: true,
  },
  {
    title: 'Read local script & build shots',
    prompt: 'Inspect the local project folder and build a 3-shot 9:16 storyboard DAG workflow on the canvas.',
  },
  {
    title: 'Motion comic character & panels',
    prompt: 'Create a Cyber ChangAn motion comic workflow with character sheet, Nano Banana 3 keyframes, and video clips.',
  },
  {
    title: '1/10-cost H3 / HappyWan video',
    prompt: 'Add video nodes using minimax/h3-developer ($0.015/s) and alibaba/happywan ($0.045/s) for ultra-low-cost clips.',
  },
];

const SLASH_COMMANDS = [
  { cmd: '/feishu', label: '读取飞书文档 / 分镜表', insert: '请帮我读取这条飞书文档或分镜表链接，先总结概况再导入画布：', pluginId: 'feishu-doc-importer' as AgentPluginId },
  { cmd: '/director', label: 'AI 导演拆解分镜', insert: '请作为 AI 导演帮我拆解故事分镜并自动生成节点工作流：' },
  { cmd: '/short-drama', label: '9:16 短剧全流程', insert: '请帮我搭建一套 9:16 竖屏短剧工作流（剧本 -> 关键帧 -> H3 $0.015/s -> TTS -> FFmpeg 合成）：' },
  { cmd: '/comic-drama', label: '国风赛博漫剧全流程', insert: '请帮我搭建国风赛博漫剧工作流（角色设定 -> 漫剧分格 -> 视频动效 -> 旁白 -> 成片）：' },
  { cmd: '/stitch', label: 'FFmpeg 合成成片', insert: '请汇总当前画布的所有视频片段和音频，调用 opentv_stitch_video 导出最终 MP4 成片。' },
];

export const AgentPanel: React.FC = () => {
  const navigate = useNavigate();
  const locale = useAppStore((s) => s.locale);
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const agentDock = useAppStore((s) => s.agentDock);
  const setAgentDock = useAppStore((s) => s.setAgentDock);
  const agentComposerDraft = useAppStore((s) => s.agentComposerDraft);
  const clearAgentComposerDraft = useAppStore((s) => s.clearAgentComposerDraft);
  const sessionsMap = useAppStore((s) => s.sessions);
  const activeSessionMap = useAppStore((s) => s.activeSessionId);
  const localAgents = useAppStore((s) => s.localAgents);
  const models = useAppStore((s) => s.models);
  const canvas = useAppStore((s) => s.getActiveCanvas());
  const selectedNodeIds = useAppStore((s) => s.selectedNodeIds);
  const selectNode = useAppStore((s) => s.selectNode);
  const projectAssets = useAppStore((s) => s.projectAssets);
  const createSession = useAppStore((s) => s.createSession);
  const setActiveSession = useAppStore((s) => s.setActiveSession);
  const sendAgentMessage = useAppStore((s) => s.sendAgentMessage);
  const uploadAsset = useAppStore((s) => s.uploadAsset);
  const pushToast = useAppStore((s) => s.pushToast);

  const [input, setInput] = useState('');
  const [selectedAgentId, setSelectedAgentId] = useState('opentv-native');
  const [selectedModelId, setSelectedModelId] = useState('openai/gpt-6.3-astra-codex');
  const [execMode, setExecMode] = useState<AgentExecutionMode>('auto');
  const [mentions, setMentions] = useState<MentionItem[]>([]);
  const [attachments, setAttachments] = useState<AssetRef[]>([]);
  const [attachedPlugins, setAttachedPlugins] = useState<AgentPluginId[]>([]);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [mentionOpen, setMentionOpen] = useState(false);
  const [mentionQuery, setMentionQuery] = useState('');
  const [slashOpen, setSlashOpen] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [sending, setSending] = useState(false);

  // Floating drag coordinates
  const [floatPos, setFloatPos] = useState({ x: 0, y: 96 });
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const streamEndRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);

  const isZh = locale === 'zh-CN';

  useEffect(() => {
    setFloatPos({ x: Math.max(24, window.innerWidth - 416), y: 96 });
  }, []);

  const sessions = activeProjectId ? sessionsMap[activeProjectId] ?? [] : [];
  const activeSessionId = activeProjectId ? activeSessionMap[activeProjectId] : undefined;
  const activeSession = sessions.find((s) => s.id === activeSessionId) ?? sessions[0];

  useEffect(() => {
    if (activeSession) {
      if (activeSession.agentId) setSelectedAgentId(activeSession.agentId);
      if (activeSession.modelId) setSelectedModelId(activeSession.modelId);
      if (activeSession.mode) setExecMode(activeSession.mode);
    }
  }, [activeSession?.id]);

  useEffect(() => {
    streamEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeSession?.messages.length]);

  useEffect(() => {
    if (!agentComposerDraft) return;
    setAttachedPlugins((prev) => {
      const next = [...prev];
      for (const pid of agentComposerDraft.plugins) {
        if (!next.includes(pid)) next.push(pid);
      }
      return next;
    });
    if (agentComposerDraft.prompt !== undefined) {
      setInput(agentComposerDraft.prompt);
    }
    clearAgentComposerDraft();
    window.setTimeout(() => {
      textareaRef.current?.focus();
    }, 60);
  }, [agentComposerDraft, clearAgentComposerDraft]);

  useEffect(() => {
    if (!mentionOpen && !slashOpen && !plusMenuOpen) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMentionOpen(false);
        setSlashOpen(false);
        setPlusMenuOpen(false);
      }
    };
    const onOutsideClick = (e: MouseEvent) => {
      if (composerRef.current && !composerRef.current.contains(e.target as Node)) {
        setMentionOpen(false);
        setSlashOpen(false);
        setPlusMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onEsc);
    window.addEventListener('mousedown', onOutsideClick);
    return () => {
      window.removeEventListener('keydown', onEsc);
      window.removeEventListener('mousedown', onOutsideClick);
    };
  }, [mentionOpen, slashOpen, plusMenuOpen]);

  // Dragging logic for floating mode
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!dragRef.current) return;
      const dx = e.clientX - dragRef.current.startX;
      const dy = e.clientY - dragRef.current.startY;
      setFloatPos({
        x: Math.min(Math.max(12, dragRef.current.origX + dx), Math.max(12, window.innerWidth - 412)),
        y: Math.min(Math.max(12, dragRef.current.origY + dy), Math.max(12, window.innerHeight - 160)),
      });
    };
    const onUp = () => {
      dragRef.current = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const textModels = useMemo(() => models.filter((m) => m.modality === 'text'), [models]);
  const canvasNodes = canvas?.nodes ?? [];
  const selectedNodes = useMemo(
    () => canvasNodes.filter((n) => selectedNodeIds.includes(n.id)),
    [canvasNodes, selectedNodeIds],
  );
  const assets = activeProjectId ? projectAssets[activeProjectId] ?? [] : [];

  // Mention autocomplete items: Models (including H3-Highspeed / HappyWan / MAGI-2 / Seedance / Kling) + Nodes + Assets
  const mentionCandidates: MentionItem[] = useMemo(() => {
    const items: MentionItem[] = [];
    for (const m of models) {
      if (m.modality === 'video' || m.modality === 'image' || m.modality === 'audio' || m.featured) {
        items.push({
          kind: 'model',
          id: m.id,
          label: m.displayName,
          sublabel: m.priceLabel ?? m.id,
          value: m.id,
          modality: m.modality,
        });
      }
    }
    for (const n of canvasNodes) {
      items.push({
        kind: 'node',
        id: n.id,
        label: n.data.label,
        sublabel: n.type,
        value: n.id,
        nodeType: n.type,
      });
    }
    for (const a of assets) {
      items.push({
        kind: 'asset',
        id: a.id,
        label: a.name,
        sublabel: a.relativePath,
        value: a.relativePath,
        relativePath: a.relativePath,
      });
    }
    const q = mentionQuery.trim().toLowerCase();
    if (!q) return items.slice(0, 18);
    return items
      .filter(
        (it) =>
          it.label.toLowerCase().includes(q) ||
          it.id.toLowerCase().includes(q) ||
          (it.sublabel ?? '').toLowerCase().includes(q),
      )
      .slice(0, 18);
  }, [models, canvasNodes, assets, mentionQuery]);

  if (agentDock === 'closed') {
    return (
      <Button
        type="button"
        variant="primary"
        size="lg"
        className="otv-agent-reopen-pill"
        icon={<Sparkles size={14} aria-hidden="true" />}
        onClick={() => setAgentDock('sidebar')}
      >
        <span>OpenTV Agent</span>
      </Button>
    );
  }

  const handleInputChange = (val: string) => {
    setInput(val);
    const atMatch = val.match(/@([^\s@]{0,24})$/);
    if (atMatch) {
      setMentionQuery(atMatch[1]);
      setMentionOpen(true);
      setSlashOpen(false);
      return;
    }
    setMentionOpen(false);
    if (val.startsWith('/') && !val.includes(' ')) {
      setSlashOpen(true);
    } else {
      setSlashOpen(false);
    }
  };

  const pickMention = (item: MentionItem) => {
    const cleaned = input.replace(/@([^\s@]{0,24})$/, '');
    const spacer = cleaned && !cleaned.endsWith(' ') ? ' ' : '';
    setInput(`${cleaned}${spacer}@${item.label} `);
    setMentions((prev) => (prev.some((m) => m.id === item.id && m.kind === item.kind) ? prev : [...prev, item]));
    setMentionOpen(false);
    setMentionQuery('');
    textareaRef.current?.focus();
  };

  const handleUploadAttachment = async (files: FileList | null) => {
    if (!files || files.length === 0 || !activeProjectId) return;
    try {
      for (const file of Array.from(files)) {
        const uploaded = await uploadAsset(activeProjectId, file);
        setAttachments((prev) => [...prev, uploaded]);
      }
      pushToast(isZh ? '已附加本地文件到对话' : 'Attached file to Agent context', 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Upload failed', 'error');
    }
  };

  const togglePluginChip = (pluginId: AgentPluginId) => {
    const exists = attachedPlugins.includes(pluginId);
    setAttachedPlugins((prev) =>
      exists ? prev.filter((id) => id !== pluginId) : [...prev, pluginId],
    );
    trackUiClick('agent_panel', 'toggle_plugin', {
      plugin_id: pluginId,
      action: exists ? 'remove' : 'attach',
    });
    setPlusMenuOpen(false);
    textareaRef.current?.focus();
  };

  const handleSend = async (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    if (!text || !activeProjectId || sending) return;
    const prevInput = input;
    const currentMentions = mentions;
    const currentAttachments = attachments;
    const currentPlugins = attachedPlugins;
    setSending(true);
    try {
      let sid = activeSession?.id;
      if (!sid) {
        const created = await createSession(activeProjectId, {
          agentId: selectedAgentId,
          modelId: selectedModelId,
          mode: execMode,
        });
        sid = created.id;
      }
      if (!overrideText) setInput('');
      setMentions([]);
      setAttachments([]);
      setAttachedPlugins([]);
      await sendAgentMessage(activeProjectId, sid, {
        content: text,
        agentId: selectedAgentId,
        modelId: selectedModelId,
        mode: execMode,
        mentions: currentMentions,
        attachments: currentAttachments,
        ...(currentPlugins.length > 0 ? { plugins: currentPlugins } : {}),
        selectedNodeIds,
      });
    } catch {
      if (!overrideText) setInput(prevInput);
      setMentions(currentMentions);
      setAttachments(currentAttachments);
      setAttachedPlugins(currentPlugins);
    } finally {
      setSending(false);
    }
  };

  const handleNewSession = async () => {
    if (!activeProjectId) return;
    await createSession(activeProjectId, {
      title: isZh ? `新对话 ${sessions.length + 1}` : `Session ${sessions.length + 1}`,
      agentId: selectedAgentId,
      modelId: selectedModelId,
      mode: execMode,
    });
  };

  const quickPrompts = isZh ? QUICK_AGENT_PROMPTS_ZH : QUICK_AGENT_PROMPTS_EN;
  const messages = activeSession?.messages ?? [];
  const activeAgentLabel =
    selectedAgentId === 'opentv-native'
      ? isZh
        ? '内置 Agent'
        : 'Native Agent'
      : localAgents.find((a) => a.id === selectedAgentId)?.label ?? selectedAgentId;
  const activeModelLabel =
    textModels.find((m) => m.id === selectedModelId)?.displayName ?? selectedModelId;

  const panelClass = agentDock === 'floating' ? 'otv-agent-floating' : 'otv-agent-sidebar';
  const panelStyle: React.CSSProperties | undefined =
    agentDock === 'floating' ? { left: `${floatPos.x}px`, top: `${floatPos.y}px` } : undefined;

  return (
    <aside className={panelClass} style={panelStyle} aria-label="OpenTV Agent">
      {/* Clean Single-Row Header matching LibTV */}
      <div
        className="otv-agent-header"
        style={agentDock === 'floating' ? { cursor: 'grab' } : undefined}
        onMouseDown={(e) => {
          if (agentDock !== 'floating') return;
          const target = e.target as HTMLElement;
          if (target.closest('button, select, input')) return;
          dragRef.current = {
            startX: e.clientX,
            startY: e.clientY,
            origX: floatPos.x,
            origY: floatPos.y,
          };
        }}
      >
        <div className="otv-agent-header-row">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flex: '1 1 auto' }}>
            <SelectDropdown
              variant="ghost"
              size="md"
              style={{
                flex: '1 1 auto',
                minWidth: 0,
                fontWeight: 600,
                paddingLeft: 'var(--od-space-6)',
                paddingRight: 'var(--od-space-6)',
              }}
              value={activeSession?.id ?? ''}
              onValueChange={(val) => {
                if (activeProjectId && val) setActiveSession(activeProjectId, val);
              }}
              ariaLabel={isZh ? '切换对话' : 'Switch session'}
              options={
                sessions.length === 0
                  ? [{ value: '', label: isZh ? '新对话' : 'New Chat' }]
                  : sessions.map((s) => ({ value: s.id, label: s.title }))
              }
            />
            <span className="otv-badge" style={{ height: 20, padding: '0 7px', fontSize: 10.5 }}>
              {isZh ? '本地' : 'Local'}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
            <IconButton
              type="button"
              variant="ghost"
              size="md"
              title={isZh ? '新建对话' : 'New Session'}
              aria-label={isZh ? '新建对话' : 'New Session'}
              icon={<Plus size={14} strokeWidth={1.8} aria-hidden="true" />}
              onClick={() => void handleNewSession()}
            />
            <IconButton
              type="button"
              variant="ghost"
              size="md"
              title={isZh ? '切换 Agent / 模型' : 'Agent & Model Settings'}
              aria-label={isZh ? '切换 Agent / 模型' : 'Agent & Model Settings'}
              icon={<Cpu size={14} strokeWidth={1.7} aria-hidden="true" />}
              onClick={() => setConfigOpen((v) => !v)}
            />
            <IconButton
              type="button"
              variant="ghost"
              size="md"
              title={agentDock === 'floating' ? (isZh ? '停靠右侧栏' : 'Dock Sidebar') : isZh ? '浮动窗口' : 'Float Window'}
              aria-label={agentDock === 'floating' ? (isZh ? '停靠右侧栏' : 'Dock Sidebar') : isZh ? '浮动窗口' : 'Float Window'}
              icon={
                agentDock === 'floating' ? (
                  <Minimize2 size={14} strokeWidth={1.7} aria-hidden="true" />
                ) : (
                  <Maximize2 size={14} strokeWidth={1.7} aria-hidden="true" />
                )
              }
              onClick={() => setAgentDock(agentDock === 'floating' ? 'sidebar' : 'floating')}
            />
            <IconButton
              type="button"
              variant="ghost"
              size="md"
              title={isZh ? '收起 Agent 面板' : 'Close Agent Panel'}
              aria-label={isZh ? '收起 Agent 面板' : 'Close Agent Panel'}
              icon={
                agentDock === 'floating' ? (
                  <X size={14} strokeWidth={1.7} aria-hidden="true" />
                ) : (
                  <PanelRightClose size={14} strokeWidth={1.7} aria-hidden="true" />
                )
              }
              onClick={() => setAgentDock('closed')}
            />
          </div>
        </div>

        {configOpen && (
          <div className="otv-agent-header-row" style={{ paddingTop: 4 }}>
            <SelectDropdown
              size="md"
              style={{ flex: '1 1 0', fontSize: 'var(--od-text-sm)' }}
              value={selectedAgentId}
              onValueChange={setSelectedAgentId}
              ariaLabel={isZh ? '选择 Agent' : 'Select Agent'}
              options={[
                {
                  value: 'opentv-native',
                  label: isZh ? 'OpenTV 内置 Agent' : 'OpenTV Native Agent',
                },
                ...localAgents.map((a) => ({
                  value: a.id,
                  label: a.installed ? a.label : `${a.label} ${isZh ? '(未安装)' : '(Not Installed)'}`,
                  disabled: !a.installed,
                })),
              ]}
            />

            <SelectDropdown
              size="md"
              placement="bottom-end"
              style={{ flex: '1 1 0', fontSize: 'var(--od-text-sm)' }}
              value={selectedModelId}
              onValueChange={setSelectedModelId}
              ariaLabel={isZh ? '选择 Agent 模型' : 'Select Agent Model'}
              options={textModels.map((m) => ({
                value: m.id,
                label: m.displayName,
              }))}
            />
          </div>
        )}
      </div>

      {/* Message Stream or Empty State */}
      <div className="otv-agent-stream">
        {messages.length === 0 ? (
          <div className="otv-agent-empty">
            <div className="otv-agent-hero-icon">
              <Bot size={24} />
            </div>
            <div style={{ fontSize: 14, fontWeight: 600, maxWidth: 260 }}>
              {isZh ? '让创作 Agent 直接操控画布与本地项目' : 'Let Creative Agents Orchestrate Your Canvas & Folder'}
            </div>
            <div className="otv-subtle" style={{ fontSize: 12, maxWidth: 280 }}>
              {isZh
                ? '输入需求或 @模型 / @节点 / @资产，内置或本地 CLI Agent 将自动搭建并运行分镜工作流。'
                : 'Describe a short drama or @mention models, nodes, and local files.'}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 7, width: '100%', marginTop: 4 }}>
              {quickPrompts.map((qp) => (
                <Button
                  key={qp.title}
                  type="button"
                  variant="plain"
                  className="otv-agent-prompt-card"
                  onClick={() => {
                    if (qp.prefillOnly) {
                      if (qp.pluginId) {
                        setAttachedPlugins((prev) =>
                          prev.includes(qp.pluginId!) ? prev : [...prev, qp.pluginId!],
                        );
                      }
                      setInput(qp.prompt);
                      textareaRef.current?.focus();
                    } else {
                      void handleSend(qp.prompt);
                    }
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--od-space-6)', minWidth: 0 }}>
                    {qp.pluginId && <PluginLogo pluginId={qp.pluginId} size={16} />}
                    <span>{qp.title}</span>
                  </span>
                  <ArrowRight size={13} className="otv-subtle" style={{ flexShrink: 0 }} aria-hidden="true" />
                </Button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) =>
            msg.role === 'user' ? (
              <div key={msg.id} className="otv-msg-user">
                {msg.plugins && msg.plugins.length > 0 && (
                  <div style={{ display: 'flex', gap: 'var(--od-space-4)', flexWrap: 'wrap', marginBottom: 'var(--od-space-6)' }}>
                    {msg.plugins.map((pid) => {
                      const meta = AGENT_PLUGIN_OPTIONS.find((p) => p.id === pid);
                      return (
                        <span key={pid} className="otv-badge otv-badge-accent" style={{ fontSize: 'var(--od-text-xs)' }}>
                          <PluginLogo pluginId={pid} size={13} />
                          <span>{meta ? (isZh ? meta.labelZh : meta.labelEn) : pid}</span>
                        </span>
                      );
                    })}
                  </div>
                )}
                {msg.content}
              </div>
            ) : (
              <div key={msg.id} className="otv-msg-assistant">
                {msg.toolCalls && msg.toolCalls.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    {msg.toolCalls.map((tc) => (
                      <details key={tc.id} className="otv-tool-chip">
                        <summary>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                            {tc.status === 'running' ? (
                              <Loader2 size={12} className="otv-spin" />
                            ) : tc.status === 'error' ? (
                              <AlertCircle size={12} style={{ color: 'var(--otv-danger)' }} />
                            ) : (
                              <CheckCircle2 size={12} style={{ color: 'var(--otv-success)' }} />
                            )}
                            <code>{tc.name}</code>
                          </span>
                          <ChevronDown size={12} className="otv-subtle" />
                        </summary>
                        <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <pre className="otv-code-block" style={{ padding: '6px 8px', fontSize: 10.5 }}>
                            {JSON.stringify(tc.arguments, null, 2)}
                          </pre>
                          {(tc.resultSummary || tc.error) && (
                            <div className="otv-muted" style={{ fontSize: 11 }}>
                              {tc.error ?? tc.resultSummary}
                            </div>
                          )}
                        </div>
                      </details>
                    ))}
                  </div>
                )}

                <div>
                  {msg.content || (msg.streaming ? (isZh ? '思考与编排工作流中...' : 'Orchestrating workflow...') : '')}
                </div>
              </div>
            ),
          )
        )}
        <div ref={streamEndRef} />
      </div>

      {/* Composer */}
      <div ref={composerRef} className="otv-agent-composer">
        {/* @ Mention Autocomplete Popover */}
        {mentionOpen && (
          <div className="otv-popover otv-mention-popover">
            <div className="otv-subtle" style={{ fontSize: 11, fontWeight: 600, padding: '4px 6px' }}>
              {isZh ? '提及 @模型 / @节点 / @资源' : 'Mention @Model / @Node / @Asset'}
            </div>
            {mentionCandidates.length === 0 ? (
              <div className="otv-subtle" style={{ fontSize: 11.5, padding: '8px' }}>
                {isZh ? '无匹配结果' : 'No matches'}
              </div>
            ) : (
              mentionCandidates.map((item) => (
                <Button
                  key={`${item.kind}:${item.id}`}
                  type="button"
                  variant="plain"
                  className="otv-mention-item"
                  onClick={() => pickMention(item)}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
                    <span style={{ fontWeight: 600 }}>{item.label}</span>
                    {item.sublabel && (
                      <span className="otv-subtle" style={{ fontSize: 10.5 }}>
                        {item.sublabel}
                      </span>
                    )}
                  </div>
                  <span
                    className={`otv-badge ${
                      item.kind === 'model' ? 'otv-badge-gold' : item.kind === 'node' ? 'otv-badge-accent' : 'otv-badge-cyan'
                    }`}
                  >
                    {item.kind === 'model'
                      ? isZh
                        ? '模型'
                        : 'Model'
                      : item.kind === 'node'
                        ? isZh
                          ? '节点'
                          : 'Node'
                        : isZh
                          ? '资源'
                          : 'Asset'}
                  </span>
                </Button>
              ))
            )}
          </div>
        )}

        {/* + Plugin & Context Popover (LibTV-style) */}
        {plusMenuOpen && (
          <div
            className="otv-popover otv-mention-popover"
            style={{ maxHeight: 340 }}
            data-testid="agent-plus-menu"
          >
            <div className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)', fontWeight: 600, padding: 'var(--od-space-4) var(--od-space-6)' }}>
              {isZh ? '上下文与文件' : 'Context & Files'}
            </div>
            <Button
              type="button"
              variant="plain"
              className="otv-mention-item"
              onClick={() => {
                setPlusMenuOpen(false);
                fileInputRef.current?.click();
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--od-space-8)' }}>
                <Upload size={13} className="otv-subtle" aria-hidden="true" />
                <span>{isZh ? '上传本地文件 / 剧本' : 'Upload Local File / Script'}</span>
              </span>
            </Button>
            <Button
              type="button"
              variant="plain"
              className="otv-mention-item"
              onClick={() => {
                setPlusMenuOpen(false);
                setMentionOpen(true);
                setSlashOpen(false);
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--od-space-8)' }}>
                <AtSign size={13} className="otv-subtle" aria-hidden="true" />
                <span>{isZh ? '@ 引用模型 / 节点 / 资产' : '@ Mention Model / Node / Asset'}</span>
              </span>
            </Button>

            <div
              style={{
                borderTop: '1px solid var(--otv-border-subtle)',
                margin: 'var(--od-space-6) 0 var(--od-space-4)',
                paddingTop: 'var(--od-space-6)',
              }}
            >
              <div className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)', fontWeight: 600, padding: 'var(--od-space-2) var(--od-space-6) var(--od-space-4)' }}>
                {isZh ? '插件' : 'Plugins'}
              </div>
              {AGENT_PLUGIN_OPTIONS.map((plugin) => {
                const active = attachedPlugins.includes(plugin.id);
                return (
                  <Button
                    key={plugin.id}
                    type="button"
                    variant="plain"
                    className={`otv-mention-item ${active ? 'active' : ''}`}
                    onClick={() => togglePluginChip(plugin.id)}
                    data-testid={
                      plugin.id === 'feishu-doc-importer'
                        ? 'agent-plus-plugin-feishu'
                        : 'agent-plus-plugin-markdown'
                    }
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-8)', minWidth: 0 }}>
                      <PluginLogo pluginId={plugin.id} size={24} />
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-2)', minWidth: 0 }}>
                        <span style={{ fontWeight: 600 }}>{isZh ? plugin.labelZh : plugin.labelEn}</span>
                        <span className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>
                          {isZh ? plugin.subZh : plugin.subEn}
                        </span>
                      </div>
                    </div>
                    {active && <Check size={13} className="otv-accent-text" aria-hidden="true" />}
                  </Button>
                );
              })}
            </div>

            <div
              style={{
                borderTop: '1px solid var(--otv-border-subtle)',
                marginTop: 'var(--od-space-6)',
                paddingTop: 'var(--od-space-4)',
              }}
            >
              <Button
                type="button"
                variant="plain"
                className="otv-mention-item"
                onClick={() => {
                  setPlusMenuOpen(false);
                  void navigate(homeTabToPath('plugins'));
                }}
                data-testid="agent-plus-manage-plugins"
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--od-space-8)' }}>
                  <Settings2 size={13} className="otv-subtle" aria-hidden="true" />
                  <span>{isZh ? '管理插件' : 'Manage Plugins'}</span>
                </span>
                <Plug size={12} className="otv-subtle" aria-hidden="true" />
              </Button>
            </div>
          </div>
        )}

        {/* / Skill Shortcut Menu */}
        {slashOpen && (
          <div className="otv-popover otv-mention-popover">
            <div className="otv-subtle" style={{ fontSize: 11, fontWeight: 600, padding: '4px 6px' }}>
              {isZh ? '内置创作技能快捷指令' : 'Built-in Skill Shortcuts'}
            </div>
            {SLASH_COMMANDS.map((sc) => (
              <Button
                key={sc.cmd}
                type="button"
                variant="plain"
                className="otv-mention-item"
                onClick={() => {
                  setInput(sc.insert);
                  if (sc.pluginId) {
                    setAttachedPlugins((prev) =>
                      prev.includes(sc.pluginId!) ? prev : [...prev, sc.pluginId!],
                    );
                  }
                  setSlashOpen(false);
                  textareaRef.current?.focus();
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--od-space-6)', fontWeight: 600 }}>
                  {sc.pluginId && <PluginLogo pluginId={sc.pluginId} size={15} />}
                  <span>{sc.cmd}</span>
                </span>
                <span className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>{sc.label}</span>
              </Button>
            ))}
          </div>
        )}

        {/* Attached Plugin Pills, Selected Nodes & Uploaded Files */}
        {(attachedPlugins.length > 0 || selectedNodes.length > 0 || attachments.length > 0 || mentions.length > 0) && (
          <div className="otv-agent-chips-row">
            {attachedPlugins.map((pid) => {
              const meta = AGENT_PLUGIN_OPTIONS.find((p) => p.id === pid);
              return (
                <span
                  key={pid}
                  className="otv-badge otv-badge-accent"
                  style={{ gap: 'var(--od-space-5)', padding: 'var(--od-space-2) var(--od-space-8)', fontSize: 'var(--od-text-xs)' }}
                  data-testid={`agent-plugin-chip-${pid}`}
                >
                  <PluginLogo pluginId={pid} size={14} />
                  <span>{meta ? (isZh ? meta.labelZh : meta.labelEn) : pid}</span>
                  <Button
                    type="button"
                    variant="plain"
                    style={{ display: 'inline-flex', padding: 0, color: 'inherit', cursor: 'pointer' }}
                    aria-label={isZh ? `移除插件 ${meta?.labelZh ?? pid}` : `Remove plugin ${meta?.labelEn ?? pid}`}
                    onClick={() => togglePluginChip(pid)}
                    data-testid={`agent-plugin-chip-remove-${pid}`}
                  >
                    <X size={11} aria-hidden="true" />
                  </Button>
                </span>
              );
            })}
            {selectedNodes.map((n) => (
              <span key={n.id} className="otv-badge otv-badge-accent">
                <span>{n.data.label}</span>
                <Button
                  type="button"
                  variant="plain"
                  style={{ display: 'inline-flex', padding: 0, color: 'inherit', cursor: 'pointer' }}
                  aria-label="Detach node"
                  onClick={() => selectNode(null)}
                >
                  <X size={11} aria-hidden="true" />
                </Button>
              </span>
            ))}
            {attachments.map((att, idx) => (
              <span key={`${att.relativePath}-${idx}`} className="otv-badge otv-badge-cyan">
                <span>{att.name}</span>
                <Button
                  type="button"
                  variant="plain"
                  style={{ display: 'inline-flex', padding: 0, color: 'inherit', cursor: 'pointer' }}
                  aria-label={isZh ? '移除附件' : 'Remove attachment'}
                  onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                >
                  <X size={11} aria-hidden="true" />
                </Button>
              </span>
            ))}
          </div>
        )}

        <div className="otv-agent-composer-box">
          <textarea
            ref={textareaRef}
            rows={2}
            value={input}
            onChange={(e) => handleInputChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && (mentionOpen || slashOpen || plusMenuOpen)) {
                e.preventDefault();
                setMentionOpen(false);
                setSlashOpen(false);
                setPlusMenuOpen(false);
                return;
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder={
              attachedPlugins.includes('feishu-doc-importer')
                ? isZh
                  ? '粘贴飞书文档 / Wiki / 多维表格 / 电子表格链接，或说明你的创作要求...'
                  : 'Paste a Feishu Doc, Wiki, Bitable, or Sheet URL and describe what to do...'
                : isZh
                  ? '输入 @ 引用节点，点 + 选择飞书等插件，或指定模型完成任务...'
                  : 'Type @ to mention, click + for Feishu plugin, or specify a model...'
            }
            data-testid="agent-composer-textarea"
          />

          <div className="otv-agent-header-row">
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-2)', flex: '1 1 0', minWidth: 0, overflow: 'hidden' }}>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                style={{ display: 'none' }}
                onChange={(e) => void handleUploadAttachment(e.target.files)}
              />
              <IconButton
                type="button"
                variant="ghost"
                size="sm"
                style={{ width: 25, height: 25, flexShrink: 0 }}
                title={isZh ? '添加插件 / 文件 / 上下文' : 'Add Plugin / File / Context'}
                aria-label={isZh ? '添加插件 / 文件 / 上下文' : 'Add Plugin / File / Context'}
                icon={<Plus size={14} strokeWidth={1.9} aria-hidden="true" />}
                onClick={() => {
                  setPlusMenuOpen((v) => !v);
                  setMentionOpen(false);
                  setSlashOpen(false);
                }}
                data-testid="agent-plus-btn"
              />
              <IconButton
                type="button"
                variant="ghost"
                size="sm"
                style={{ width: 25, height: 25, flexShrink: 0 }}
                title={isZh ? '@ 提及模型/节点/资源' : '@ Mention'}
                aria-label={isZh ? '@ 提及模型/节点/资源' : '@ Mention'}
                icon={<AtSign size={13} strokeWidth={1.7} aria-hidden="true" />}
                onClick={() => {
                  setMentionOpen((v) => !v);
                  setSlashOpen(false);
                  setPlusMenuOpen(false);
                }}
              />
              <IconButton
                type="button"
                variant="ghost"
                size="sm"
                style={{ width: 25, height: 25, flexShrink: 0 }}
                title={isZh ? '/ 快捷导演技能' : '/ Skill shortcuts'}
                aria-label={isZh ? '/ 快捷导演技能' : '/ Skill shortcuts'}
                icon={<Slash size={13} strokeWidth={1.7} aria-hidden="true" />}
                onClick={() => {
                  setSlashOpen((v) => !v);
                  setMentionOpen(false);
                  setPlusMenuOpen(false);
                }}
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                style={{ height: 25, padding: '0 var(--od-space-6)', fontSize: 'var(--od-text-xs)', minWidth: 0, maxWidth: 108, overflow: 'hidden' }}
                onClick={() => setConfigOpen((v) => !v)}
                title={`${activeAgentLabel} · ${activeModelLabel}`}
              >
                <span className="otv-tab-label">{activeAgentLabel}</span>
              </Button>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-4)', flexShrink: 0 }}>
              <SelectDropdown
                variant="ghost"
                size="sm"
                placement="top-end"
                style={{ fontSize: 'var(--od-text-sm)' }}
                value={execMode}
                onValueChange={(val) => setExecMode(val as AgentExecutionMode)}
                ariaLabel={isZh ? '执行模式' : 'Execution Mode'}
                options={[
                  { value: 'auto', label: isZh ? '自动' : 'Auto' },
                  { value: 'plan', label: isZh ? '仅规划' : 'Plan' },
                  { value: 'canvas-only', label: isZh ? '仅改画布' : 'Canvas Only' },
                ]}
              />

              <Button
                type="button"
                variant="primary"
                size="sm"
                className="otv-btn-primary"
                loading={sending}
                disabled={!input.trim() || !activeProjectId}
                icon={sending ? undefined : <Send size={12} aria-hidden="true" />}
                onClick={() => void handleSend()}
              >
                <span>{isZh ? '发送' : 'Send'}</span>
              </Button>
            </div>
          </div>
        </div>
      </div>
    </aside>
  );
};
