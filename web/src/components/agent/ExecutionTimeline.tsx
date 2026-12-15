import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Crosshair,
  FileCode2,
  FolderSearch,
  Globe,
  Layers,
  ListChecks,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Terminal,
  ThumbsDown,
  ThumbsUp,
  Wrench,
  XCircle,
} from 'lucide-react';
import type {
  AgentApproval,
  AgentPlanEntry,
  AgentToolCategory,
  AgentToolEvent,
  AgentTurnActivity,
} from '@shared/agent-types';
import { isReadOnlyAgentTool } from '@shared/agent-utils';
import type { AgentMessage, AgentSession } from '@shared/types';
import { BillingNotice } from '@/components/common/BillingNotice';
import { useAppStore } from '@/store/useAppStore';
import { ChangedFilesTree } from './ChangedFilesTree';
import { ChoiceCard } from './ChoiceCard';
import { SimpleMarkdown } from './SimpleMarkdown';
import { Button } from 'open-design-ui/button';
import { tx } from '@/i18n/runtime';

export interface ExecutionTimelineProps {
  session: AgentSession;
  isZh: boolean;
  onChoiceSubmit: (summaryText: string, response: NonNullable<AgentMessage['choiceCardResponse']>) => void;
  onContinueTurn: (promptText: string) => void;
}

type TimelineTurn = {
  id: string;
  userMessage?: AgentMessage;
  steps: AgentMessage[];
  finalAssistant?: AgentMessage;
  isActiveTurn: boolean;
};

type GroupedStep =
  | { kind: 'message'; message: AgentMessage }
  | { kind: 'prep_group'; id: string; messages: AgentMessage[] };

function formatDurationMs(ms?: number): string {
  if (!ms || ms < 1000) return '<1s';
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m ${s}s`;
}

function formatTokens(n?: number): string {
  if (!n) return '';
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function categoryIcon(cat?: AgentToolCategory, status?: AgentToolEvent['status']) {
  if (status === 'running') return <Loader2 size={13} className="otv-spin otv-tool-icon-running" />;
  if (status === 'failed') return <XCircle size={13} className="otv-tool-icon-failed" />;
  switch (cat) {
    case 'file_read':
    case 'search':
      return <FolderSearch size={13} className="otv-tool-icon-read" />;
    case 'file_edit':
    case 'file_write':
    case 'file_delete':
      return <FileCode2 size={13} className="otv-tool-icon-edit" />;
    case 'command':
      return <Terminal size={13} className="otv-tool-icon-cmd" />;
    case 'web':
      return <Globe size={13} className="otv-tool-icon-web" />;
    case 'canvas':
      return <Layers size={13} className="otv-tool-icon-canvas" />;
    case 'media':
      return <Sparkles size={13} className="otv-tool-icon-media" />;
    default:
      return <Wrench size={13} className="otv-tool-icon-ok" />;
  }
}

const LiveTurnTimer: React.FC<{ startedAt: number; active: boolean }> = ({ startedAt, active }) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);

  const sec = Math.max(0, Math.floor((now - startedAt) / 1000));
  const label = sec >= 60 ? `${Math.floor(sec / 60)}m ${sec % 60}s` : `${sec}s`;
  return (
    <span className="otv-live-timer">
      <Clock size={11} />
      <span>{label}</span>
    </span>
  );
};

const LivePlanCard: React.FC<{ plan: AgentPlanEntry[]; isZh: boolean }> = ({ plan, isZh }) => {
  if (!plan.length) return null;
  const doneCount = plan.filter((p) => p.status === 'completed').length;
  return (
    <div className="otv-plan-card">
      <div className="otv-plan-header">
        <span className="otv-plan-title">
          <ListChecks size={13} />
          <span>{tx('执行计划', 'Execution Plan')}</span>
        </span>
        <span className="otv-plan-count">
          {doneCount}/{plan.length}
        </span>
      </div>
      <div className="otv-plan-list">
        {plan.map((item, idx) => (
          <div key={idx} className={`otv-plan-row is-${item.status}`}>
            <span className="otv-plan-indicator">
              {item.status === 'completed' ? (
                <CheckCircle2 size={13} />
              ) : item.status === 'in_progress' ? (
                <Loader2 size={13} className="otv-spin" />
              ) : (
                <span className="otv-plan-dot" />
              )}
            </span>
            <span className="otv-plan-text">{item.content}</span>
          </div>
        ))}
      </div>
    </div>
  );
};

const ReasoningStepRow: React.FC<{ msg: AgentMessage; isZh: boolean }> = ({ msg, isZh }) => {
  const [expanded, setExpanded] = useState(Boolean(msg.streaming));
  const dur = formatDurationMs(msg.durationMs);
  return (
    <div className="otv-step-row otv-reasoning-row">
      <Button variant="plain"
        type="button"
        className="otv-step-trigger"
        onClick={() => setExpanded((v) => !v)}
      >
        <span className="otv-step-left">
          {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          <Brain size={13} className={msg.streaming ? 'otv-pulse' : ''} />
          <span className="otv-step-label">
            {msg.streaming
              ? tx('正在思考推理...', 'Thinking...')
              : tx('思考过程', 'Thought')}
          </span>
        </span>
        {msg.durationMs ? <span className="otv-step-meta">{dur}</span> : null}
      </Button>
      {expanded && (
        <div className="otv-reasoning-body">
          <SimpleMarkdown text={msg.content} compact isZh={isZh} />
        </div>
      )}
    </div>
  );
};

const ToolStepRow: React.FC<{
  msg: AgentMessage;
  projectId: string;
  isZh: boolean;
  healedAttempts?: number;
}> = ({ msg, projectId, isZh, healedAttempts = 0 }) => {
  const requestFocusNode = useAppStore((s) => s.requestFocusNode);
  const openFilePreview = useAppStore((s) => s.openFilePreview);
  const [expanded, setExpanded] = useState(false);

  const ev = msg.toolEvent;
  if (!ev) return null;

  const hasDetail = Boolean(ev.command || ev.inputPreview || ev.outputPreview || ev.files?.length);

  return (
    <div className={`otv-step-row otv-tool-row is-${ev.status}`}>
      <div className="otv-step-main-line">
        <Button variant="plain"
          type="button"
          className="otv-step-trigger"
          disabled={!hasDetail}
          onClick={() => hasDetail && setExpanded((v) => !v)}
        >
          <span className="otv-step-left">
            {hasDetail ? (
              expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />
            ) : (
              <span className="otv-step-spacer" />
            )}
            {categoryIcon(ev.category, ev.status)}
            <span className="otv-step-label">{ev.label}</span>
            {ev.summary && ev.summary !== ev.label && (
              <span className="otv-step-summary otv-truncate">{ev.summary}</span>
            )}
          </span>
          <span className="otv-step-right">
            {healedAttempts > 0 && (
              <span className="otv-healed-badge">
                {tx('重试后成功 (+{0})', 'Self-healed (+{0})', [healedAttempts])}
              </span>
            )}
            {ev.durationMs !== undefined && ev.status !== 'running' && (
              <span className="otv-step-meta">{formatDurationMs(ev.durationMs)}</span>
            )}
          </span>
        </Button>

        {ev.nodeId && (
          <Button variant="plain"
            type="button"
            className="otv-locate-node-btn"
            onClick={() => requestFocusNode(ev.nodeId!)}
            title={tx('定位到画布节点', 'Locate on Canvas')}
          >
            <Crosshair size={12} />
            <span>{tx('定位', 'Locate')}</span>
          </Button>
        )}
      </div>

      {expanded && hasDetail && (
        <div className="otv-step-detail">
          {ev.command && (
            <div className="otv-step-detail-block">
              <div className="otv-step-detail-title">{tx('命令', 'Command')}</div>
              <pre className="otv-step-detail-pre">{ev.command}</pre>
            </div>
          )}
          {ev.files?.length ? (
            <div className="otv-step-detail-block">
              <div className="otv-step-detail-title">{tx('相关文件', 'Files')}</div>
              <div className="otv-step-files-inline">
                {ev.files.map((f) => (
                  <Button variant="plain"
                    key={f.path}
                    type="button"
                    className="otv-md-file-chip"
                    onClick={() => openFilePreview(projectId, f.path, f.lineStart)}
                  >
                    <FileCode2 size={11} />
                    <span>{f.path}</span>
                  </Button>
                ))}
              </div>
            </div>
          ) : null}
          {ev.inputPreview && (
            <div className="otv-step-detail-block">
              <div className="otv-step-detail-title">{tx('输入参数', 'Arguments')}</div>
              <pre className="otv-step-detail-pre">{ev.inputPreview}</pre>
            </div>
          )}
          {ev.outputPreview && (
            <div className="otv-step-detail-block">
              <div className="otv-step-detail-title">{tx('执行结果', 'Output')}</div>
              <pre className="otv-step-detail-pre">{ev.outputPreview}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

const PrepStepsGroupRow: React.FC<{
  messages: AgentMessage[];
  projectId: string;
  isZh: boolean;
}> = ({ messages, projectId, isZh }) => {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="otv-prep-group">
      <Button variant="plain"
        type="button"
        className="otv-step-trigger otv-prep-trigger"
        onClick={() => setExpanded((v) => !v)}
      >
        <span className="otv-step-left">
          {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          <FolderSearch size={13} className="otv-tool-icon-read" />
          <span className="otv-step-label">
            {tx('已检查 {0} 项上下文信息', 'Inspected {0} context steps', [messages.length])}
          </span>
        </span>
      </Button>
      {expanded && (
        <div className="otv-prep-list">
          {messages.map((m) => (
            <ToolStepRow key={m.id} msg={m} projectId={projectId} isZh={isZh} />
          ))}
        </div>
      )}
    </div>
  );
};

const WorkLogSection: React.FC<{
  steps: AgentMessage[];
  isActiveTurn: boolean;
  activity?: AgentTurnActivity;
  projectId: string;
  isZh: boolean;
}> = ({ steps, isActiveTurn, activity, projectId, isZh }) => {
  const [expanded, setExpanded] = useState(isActiveTurn);

  useEffect(() => {
    if (isActiveTurn) setExpanded(true);
  }, [isActiveTurn]);

  // Self-heal retry collapse + prep step grouping
  const { grouped, healedCounts } = useMemo(() => {
    const failedCounts = new Map<string, number>();
    const skippedIds = new Set<string>();
    const healed = new Map<string, number>();

    for (let i = 0; i < steps.length; i++) {
      const ev = steps[i].toolEvent;
      if (!ev?.healKey) continue;
      if (ev.status === 'failed') {
        failedCounts.set(ev.healKey, (failedCounts.get(ev.healKey) ?? 0) + 1);
      } else if (ev.status === 'completed' && (failedCounts.get(ev.healKey) ?? 0) > 0) {
        const count = failedCounts.get(ev.healKey)!;
        healed.set(steps[i].id, count);
        for (let j = 0; j < i; j++) {
          if (steps[j].toolEvent?.healKey === ev.healKey && steps[j].toolEvent?.status === 'failed') {
            skippedIds.add(steps[j].id);
          }
        }
        failedCounts.delete(ev.healKey);
      }
    }

    const visibleSteps = steps.filter((s) => !skippedIds.has(s.id));
    const result: GroupedStep[] = [];
    let prepBuf: AgentMessage[] = [];

    const flushPrep = () => {
      if (!prepBuf.length) return;
      if (prepBuf.length >= 2) {
        result.push({ kind: 'prep_group', id: `prep-${prepBuf[0].id}`, messages: prepBuf });
      } else {
        result.push({ kind: 'message', message: prepBuf[0] });
      }
      prepBuf = [];
    };

    for (const s of visibleSteps) {
      if (s.role === 'tool' && isReadOnlyAgentTool(s.toolEvent)) {
        prepBuf.push(s);
      } else {
        flushPrep();
        result.push({ kind: 'message', message: s });
      }
    }
    flushPrep();

    return { grouped: result, healedCounts: healed };
  }, [steps]);

  const toolCount = steps.filter((s) => s.role === 'tool').length;
  const plan = isActiveTurn ? activity?.plan : undefined;
  if (!steps.length && (!plan || !plan.length) && !isActiveTurn) return null;

  const phaseText = isActiveTurn
    ? activity?.label ||
      (activity?.phase === 'tool'
        ? tx('正在执行工具...', 'Running tool...')
        : activity?.phase === 'streaming'
          ? tx('正在生成回复...', 'Responding...')
          : activity?.phase === 'waiting_approval'
            ? tx('等待确认授权...', 'Waiting for approval...')
            : tx('正在思考规划...', 'Thinking...'))
    : tx('执行过程 ({0} 步工具调用)', 'Work log ({0} steps)', [toolCount]);

  return (
    <div className={`otv-worklog ${isActiveTurn ? 'is-active' : ''}`}>
      <div className="otv-worklog-header-row">
        <Button variant="plain"
          type="button"
          className="otv-worklog-toggle"
          onClick={() => setExpanded((v) => !v)}
        >
          <span className="otv-worklog-left">
            {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            {isActiveTurn && <Loader2 size={13} className="otv-spin" />}
            <span className={`otv-worklog-title ${isActiveTurn ? 'otv-shimmer-text' : ''}`}>
              {phaseText}
            </span>
          </span>
          {isActiveTurn && activity?.startedAt ? (
            <LiveTurnTimer startedAt={activity.startedAt} active />
          ) : null}
        </Button>
      </div>

      {expanded && (
        <div className="otv-worklog-body">
          {plan && plan.length > 0 && <LivePlanCard plan={plan} isZh={isZh} />}
          {grouped.map((item) => {
            if (item.kind === 'prep_group') {
              return (
                <PrepStepsGroupRow
                  key={item.id}
                  messages={item.messages}
                  projectId={projectId}
                  isZh={isZh}
                />
              );
            }
            const m = item.message;
            if (m.role === 'reasoning') {
              return <ReasoningStepRow key={m.id} msg={m} isZh={isZh} />;
            }
            if (m.role === 'tool') {
              return (
                <ToolStepRow
                  key={m.id}
                  msg={m}
                  projectId={projectId}
                  isZh={isZh}
                  healedAttempts={healedCounts.get(m.id) ?? 0}
                />
              );
            }
            return (
              <div key={m.id} className="otv-commentary-msg">
                <SimpleMarkdown text={m.content} projectId={projectId} compact isZh={isZh} />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

const ApprovalCard: React.FC<{
  approval: AgentApproval;
  projectId: string;
  sessionId: string;
  isZh: boolean;
}> = ({ approval, projectId, sessionId, isZh }) => {
  const approveAgentAction = useAppStore((s) => s.approveAgentAction);
  const [busy, setBusy] = useState(false);

  const act = async (decision: 'approve' | 'deny') => {
    setBusy(true);
    try {
      await approveAgentAction(projectId, sessionId, approval.id, decision);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="otv-approval-card">
      <div className="otv-approval-header">
        <ShieldAlert size={15} />
        <span>{approval.title}</span>
      </div>
      {approval.detail && <pre className="otv-approval-detail">{approval.detail}</pre>}
      <div className="otv-approval-actions">
        <Button
          variant="secondary"
          size="sm"
          type="button"
          disabled={busy}
          onClick={() => act('deny')}
        >
          {tx('拒绝', 'Deny')}
        </Button>
        <Button
          variant="primary"
          size="sm"
          type="button"
          disabled={busy}
          onClick={() => act('approve')}
        >
          {tx('允许执行', 'Approve')}
        </Button>
      </div>
    </div>
  );
};

const TurnFooter: React.FC<{
  session: AgentSession;
  message: AgentMessage;
  isLastTurn: boolean;
  isZh: boolean;
}> = ({ session, message, isLastTurn, isZh }) => {
  const rateAgentTurn = useAppStore((s) => s.rateAgentTurn);
  const [copied, setCopied] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const existingFeedback = session.turnFeedback?.[message.id];

  const handleCopy = () => {
    void navigator.clipboard?.writeText(message.content || '');
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };

  const quickTags = [tx('结果准确', 'Accurate'), tx('节点搭建好', 'Good workflow'), tx('偏离要求', 'Off-target'), tx('耗时较长', 'Too slow')];

  const tokenTotal = isLastTurn ? session.lastTurnUsage?.totalTokens : undefined;
  const durMs = isLastTurn ? session.lastTurnDurationMs : undefined;

  return (
    <div className="otv-turn-footer">
      <div className="otv-turn-footer-meta">
        {durMs ? <span>{formatDurationMs(durMs)}</span> : null}
        {tokenTotal ? <span>· {formatTokens(tokenTotal)} tokens</span> : null}
      </div>
      <div className="otv-turn-footer-actions">
        <Button variant="plain"
          type="button"
          className="otv-icon-action"
          onClick={handleCopy}
          title={tx('复制回答', 'Copy')}
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
        </Button>
        <Button variant="plain"
          type="button"
          className={`otv-icon-action ${existingFeedback?.rating === 'positive' ? 'is-positive' : ''}`}
          onClick={() =>
            void rateAgentTurn(session.projectId, session.id, message.id, { rating: 'positive' })
          }
          title={tx('满意', 'Good')}
        >
          <ThumbsUp size={12} />
        </Button>
        <Button variant="plain"
          type="button"
          className={`otv-icon-action ${existingFeedback?.rating === 'negative' ? 'is-negative' : ''}`}
          onClick={() => {
            void rateAgentTurn(session.projectId, session.id, message.id, { rating: 'negative' });
            setFeedbackOpen((v) => !v);
          }}
          title={tx('需改进', 'Needs improvement')}
        >
          <ThumbsDown size={12} />
        </Button>
      </div>

      {feedbackOpen && (
        <div className="otv-feedback-popover">
          {quickTags.map((tag) => (
            <Button variant="plain"
              key={tag}
              type="button"
              className="otv-mini-pill-btn"
              onClick={() => {
                void rateAgentTurn(session.projectId, session.id, message.id, {
                  rating: 'negative',
                  reasons: [tag],
                });
                setFeedbackOpen(false);
              }}
            >
              {tag}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
};

export const ExecutionTimeline: React.FC<ExecutionTimelineProps> = ({
  session,
  isZh,
  onChoiceSubmit,
  onContinueTurn,
}) => {
  const turns = useMemo<TimelineTurn[]>(() => {
    const out: TimelineTurn[] = [];
    let current: TimelineTurn | null = null;

    const pushCurrent = () => {
      if (!current) return;
      // Last assistant (or streaming assistant) outside commentary becomes finalAssistant
      const reversedIdx = [...current.steps]
        .reverse()
        .findIndex((m) => m.role === 'assistant' && m.phase !== 'commentary');
      if (reversedIdx >= 0) {
        const idx = current.steps.length - 1 - reversedIdx;
        current.finalAssistant = current.steps[idx];
        current.steps = current.steps.filter((_, i) => i !== idx);
      }
      out.push(current);
      current = null;
    };

    for (const msg of session.messages) {
      if (msg.role === 'user') {
        pushCurrent();
        current = {
          id: msg.id,
          userMessage: msg,
          steps: [],
          isActiveTurn: false,
        };
      } else {
        if (!current) {
          current = {
            id: `turn-${msg.id}`,
            steps: [],
            isActiveTurn: false,
          };
        }
        if (msg.role === 'system') {
          current.steps.push(msg);
        } else {
          current.steps.push(msg);
        }
      }
    }
    pushCurrent();

    if (out.length > 0 && session.state === 'running') {
      out[out.length - 1].isActiveTurn = true;
    }
    return out;
  }, [session.messages, session.state]);

  return (
    <div className="otv-timeline">
      {turns.map((turn, turnIdx) => {
        const isLastTurn = turnIdx === turns.length - 1;
        const assistant = turn.finalAssistant;
        const changedFiles = assistant ? session.turnChangedFiles?.[assistant.id] : undefined;
        const turnUserMentions = turn.userMessage?.mentions ?? [];

        return (
          <div key={turn.id} className="otv-turn-block">
            {turn.userMessage && (
              <div className="otv-user-bubble-wrap">
                <div className="otv-user-bubble">
                  {turnUserMentions.length > 0 && (
                    <div className="otv-user-mentions">
                      {turnUserMentions.map((m) => (
                        <span key={`${m.kind}:${m.id}`} className="otv-user-mention-tag">
                          @{m.label}
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="otv-user-text">{turn.userMessage.content}</div>
                </div>
              </div>
            )}

            <WorkLogSection
              steps={turn.steps}
              isActiveTurn={turn.isActiveTurn}
              activity={turn.isActiveTurn ? session.turnActivity : undefined}
              projectId={session.projectId}
              isZh={isZh}
            />

            {assistant && (
              <div className="otv-assistant-turn otv-msg-assistant">
                {assistant.content && (
                  <SimpleMarkdown
                    text={assistant.content}
                    projectId={session.projectId}
                    isZh={isZh}
                  />
                )}
                {assistant.choiceCard && (
                  <ChoiceCard
                    card={assistant.choiceCard}
                    submittedResponse={assistant.choiceCardResponse}
                    isZh={isZh}
                    onSubmit={onChoiceSubmit}
                  />
                )}
                {changedFiles && changedFiles.length > 0 && (
                  <ChangedFilesTree
                    files={changedFiles}
                    projectId={session.projectId}
                    isZh={isZh}
                  />
                )}
                {!assistant.streaming && (
                  <TurnFooter
                    session={session}
                    message={assistant}
                    isLastTurn={isLastTurn}
                    isZh={isZh}
                  />
                )}
              </div>
            )}
          </div>
        );
      })}

      {/* Pending approvals */}
      {session.approvals?.map((apr) => (
        <ApprovalCard
          key={apr.id}
          approval={apr}
          projectId={session.projectId}
          sessionId={session.id}
          isZh={isZh}
        />
      ))}

      {/* Failure / cancellation recovery card */}
      {(session.state === 'failed' || session.state === 'cancelled') && session.error && (
        <div className={`otv-recovery-card is-${session.state}`}>
          <div className="otv-recovery-header">
            <AlertTriangle size={14} />
            <span>
              {session.errorCode === 'AUTH_ERROR'
                ? tx('Agent 认证已失效或未登录', 'Authentication Required')
                : session.errorCode === 'TIMEOUT'
                  ? tx('请求超时，可继续执行', 'Request Timed Out')
                  : session.state === 'cancelled'
                    ? tx('已停止执行', 'Stopped')
                    : tx('执行遇到错误', 'Turn Failed')}
            </span>
          </div>
          <div className="otv-recovery-msg">
            {session.state === 'failed' && session.billing
              ? <BillingNotice billing={session.billing} zh={isZh} />
              : session.error}
          </div>
          <div className="otv-recovery-actions">
            <Button
              variant="secondary"
              size="sm"
              type="button"
              onClick={() => onContinueTurn(tx('继续完成刚才的任务', 'Continue from where you stopped'))}
            >
              {session.errorCode === 'AUTH_ERROR' ? (
                <>
                  <RefreshCw size={12} />
                  <span>{tx('重新尝试', 'Retry')}</span>
                </>
              ) : (
                <>
                  <Play size={12} />
                  <span>{tx('继续执行', 'Continue')}</span>
                </>
              )}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
};
