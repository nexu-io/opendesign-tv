import React, { useMemo, useState } from 'react';
import {
  Check,
  Download,
  Loader2,
  Minimize2,
  Pencil,
  Pin,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { AgentSession, AgentTaskSummary } from '@shared/types';

const EMPTY_SESSIONS: AgentSession[] = [];
import { summarizeAgentSession } from '@shared/agent-utils';
import { api } from '@/api/client';
import { useAppStore } from '@/store/useAppStore';
import { Button } from 'open-design-ui/button';
import { tx } from '@/i18n/runtime';

export interface SessionDrawerProps {
  open: boolean;
  onClose: () => void;
  activeProjectId: string;
  activeSessionId: string;
  isZh: boolean;
  isUnread: (task: Pick<AgentTaskSummary, 'id' | 'state' | 'lastTurnId'>) => boolean;
}

export const SessionDrawer: React.FC<SessionDrawerProps> = ({
  open,
  onClose,
  activeProjectId,
  activeSessionId,
  isZh,
  isUnread,
}) => {
  const sessions = useAppStore((s) => s.sessions[activeProjectId] ?? EMPTY_SESSIONS);
  const agentTasks = useAppStore((s) => s.agentTasks);
  const projects = useAppStore((s) => s.projects);
  const createSession = useAppStore((s) => s.createSession);
  const setActiveSession = useAppStore((s) => s.setActiveSession);
  const updateAgentSession = useAppStore((s) => s.updateAgentSession);
  const deleteAgentSession = useAppStore((s) => s.deleteAgentSession);
  const compactAgentSession = useAppStore((s) => s.compactAgentSession);
  const openAgentTask = useAppStore((s) => s.openAgentTask);
  const userSettings = useAppStore((s) => s.userSettings);

  const [scope, setScope] = useState<'project' | 'all'>('project');
  const [query, setQuery] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');

  const items = useMemo(() => {
    const projectName = projects.find((p) => p.id === activeProjectId)?.name;
    const baseList: AgentTaskSummary[] =
      scope === 'project'
        ? sessions.map((s) => summarizeAgentSession(s, projectName))
        : agentTasks;
    const q = query.trim().toLowerCase();
    const filtered = q
      ? baseList.filter(
          (t) =>
            t.title.toLowerCase().includes(q) ||
            (t.projectName || '').toLowerCase().includes(q) ||
            t.agentId.toLowerCase().includes(q),
        )
      : baseList;
    return [...filtered].sort((a, b) => {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    });
  }, [scope, sessions, agentTasks, projects, activeProjectId, query]);

  if (!open) return null;

  const handleNewSession = async () => {
    const defAgent = userSettings.defaultAgent;
    await createSession(activeProjectId, {
      agentId: defAgent?.agentId || 'opentv-native',
      modelId: defAgent?.modelId,
      reasoning: defAgent?.reasoning,
      mode: 'auto',
    });
    onClose();
  };

  const commitRename = async (task: AgentTaskSummary) => {
    const trimmed = renameText.trim();
    setRenamingId(null);
    if (!trimmed || trimmed === task.title) return;
    await updateAgentSession(task.projectId, task.id, { title: trimmed });
  };

  return (
    <div className="otv-session-drawer">
      <div className="otv-session-drawer-head">
        <div className="otv-session-scope-tabs">
          <Button variant="plain"
            type="button"
            className={`otv-scope-tab ${scope === 'project' ? 'is-active' : ''}`}
            onClick={() => setScope('project')}
          >
            {tx('当前项目', 'This Project')}
          </Button>
          <Button variant="plain"
            type="button"
            className={`otv-scope-tab ${scope === 'all' ? 'is-active' : ''}`}
            onClick={() => setScope('all')}
          >
            {tx('全部任务 ({0})', 'All Tasks ({0})', [agentTasks.length])}
          </Button>
        </div>
        <div className="otv-session-head-btns">
          <Button variant="plain"
            type="button"
            className="otv-icon-action"
            onClick={handleNewSession}
            title={tx('新建会话', 'New session')}
          >
            <Plus size={14} />
          </Button>
          <Button variant="plain"
            type="button"
            className="otv-icon-action"
            onClick={onClose}
            title={tx('关闭', 'Close')}
          >
            <X size={14} />
          </Button>
        </div>
      </div>

      <div className="otv-session-search-wrap">
        <Search size={12} />
        <input
          type="text"
          data-panel-search-input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={tx('搜索历史会话或项目...', 'Search sessions...')}
        />
      </div>

      <div className="otv-session-list">
        {items.length === 0 ? (
          <div className="otv-session-empty">
            {tx('暂无匹配会话', 'No sessions found')}
          </div>
        ) : (
          items.map((task) => {
            const isCurrent = task.projectId === activeProjectId && task.id === activeSessionId;
            const unread = isUnread(task);
            const isEditing = renamingId === task.id;
            return (
              <div
                key={`${task.projectId}:${task.id}`}
                className={`otv-session-row ${isCurrent ? 'is-active' : ''}`}
              >
                {isEditing ? (
                  <div className="otv-session-rename-row">
                    <input
                      type="text"
                      className="otv-session-rename-input"
                      value={renameText}
                      autoFocus
                      onChange={(e) => setRenameText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void commitRename(task);
                        if (e.key === 'Escape') setRenamingId(null);
                      }}
                      onBlur={() => void commitRename(task)}
                    />
                    <Button variant="plain"
                      type="button"
                      className="otv-icon-action"
                      onClick={() => void commitRename(task)}
                    >
                      <Check size={12} />
                    </Button>
                  </div>
                ) : (
                  <Button variant="plain"
                    type="button"
                    className="otv-session-select-btn"
                    onClick={async () => {
                      if (task.projectId === activeProjectId) {
                        setActiveSession(task.projectId, task.id);
                      } else {
                        await openAgentTask(task.projectId, task.id);
                      }
                      onClose();
                    }}
                  >
                    <span className="otv-session-status-col">
                      {task.state === 'running' ? (
                        <Loader2 size={12} className="otv-spin otv-tool-icon-running" />
                      ) : unread ? (
                        <span className="otv-unread-dot" />
                      ) : (
                        <span className={`otv-state-dot is-${task.state}`} />
                      )}
                    </span>
                    <span className="otv-session-text-col">
                      <span className="otv-session-title otv-truncate">{task.title}</span>
                      <span className="otv-session-meta otv-truncate">
                        {scope === 'all' && task.projectName ? `${task.projectName} · ` : ''}
                        {task.agentId} · {task.messageCount} {tx('条', 'msgs')}
                      </span>
                    </span>
                  </Button>
                )}

                {!isEditing && (
                  <div className="otv-session-row-actions">
                    <Button variant="plain"
                      type="button"
                      className={`otv-icon-action ${task.pinned ? 'is-pinned' : ''}`}
                      onClick={() =>
                        void updateAgentSession(task.projectId, task.id, { pinned: !task.pinned })
                      }
                      title={tx('置顶', 'Pin')}
                    >
                      <Pin size={11} />
                    </Button>
                    <Button variant="plain"
                      type="button"
                      className="otv-icon-action"
                      onClick={() => {
                        setRenamingId(task.id);
                        setRenameText(task.title);
                      }}
                      title={tx('重命名', 'Rename')}
                    >
                      <Pencil size={11} />
                    </Button>
                    <Button variant="plain"
                      type="button"
                      className="otv-icon-action"
                      onClick={() => void compactAgentSession(task.projectId, task.id)}
                      title={tx('压缩上下文', 'Compact context')}
                    >
                      <Minimize2 size={11} />
                    </Button>
                    <a
                      className="otv-icon-action"
                      href={api.getAgentSessionExportUrl(task.projectId, task.id)}
                      download={`session-${task.id}.md`}
                      title={tx('导出 Markdown', 'Export Markdown')}
                    >
                      <Download size={11} />
                    </a>
                    <Button variant="plain"
                      type="button"
                      className="otv-icon-action is-danger"
                      onClick={() => void deleteAgentSession(task.projectId, task.id)}
                      title={tx('删除', 'Delete')}
                    >
                      <Trash2 size={11} />
                    </Button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
