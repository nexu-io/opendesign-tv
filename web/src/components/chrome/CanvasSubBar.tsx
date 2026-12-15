import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  BookmarkPlus,
  Bot,
  Building2,
  ChevronDown,
  DollarSign,
  Download,
  Gem,
  LogIn,
  LogOut,
  Plus,
  Redo2,
  RefreshCw,
  Settings,
  Share2,
  Sparkles,
  Trash2,
  Undo2,
  Wallet,
  X,
} from 'lucide-react';
import { Avatar } from 'open-design-ui/avatar';
import { Badge } from 'open-design-ui/badge';
import { Button } from 'open-design-ui/button';
import { cn } from 'open-design-ui/cn';
import { Divider } from 'open-design-ui/divider';
import {
  Dropdown,
  DropdownContent,
  DropdownItem,
  DropdownSeparator,
  DropdownTrigger,
} from 'open-design-ui/dropdown';
import { IconButton } from 'open-design-ui/icon-button';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from 'open-design-ui/popover';
import { useLocation, useNavigate } from 'react-router';
import { buildWorkspacePath, parseWorkspacePath } from '../../router/paths';
import { flushCanvasSaves } from '../../store/canvasSaves';
import { confirmCanvasLeave, useAppStore, useCanvasSaveStatus, useI18n } from '../../store/useAppStore';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { SelectDropdown } from '../common/SelectDropdown';
import {
  formatCompactUsd,
  formatPlanTierLabel,
  formatUsd,
  formatWorkspaceOptionLabel,
  formatWorkspaceScope,
} from '../../utils/accountBilling';
import { tx } from '@/i18n/runtime';
import './canvas-subbar.css';

interface PendingCanvasDelete {
  projectId: string;
  canvasId: string;
  name: string;
  positionIndex: number;
  nodeCount: number;
  isActive: boolean;
  hasDuplicateName: boolean;
}

export function CanvasSubBar({ hostChrome = false }: { hostChrome?: boolean }) {
  const t = useI18n();
  const location = useLocation();
  const navigate = useNavigate();
  const locale = useAppStore((s) => s.locale);
  const projects = useAppStore((s) => s.projects);
  const project = useAppStore((s) => s.getActiveProject());
  const createProject = useAppStore((s) => s.createProject);
  const activeCanvasId = useAppStore((s) => s.activeCanvasId);
  const loadedCanvases = useAppStore((s) => s.canvases);
  const viewMode = useAppStore((s) => s.viewMode);
  const saveStatus = useCanvasSaveStatus();
  const projectSync = useAppStore((s) => s.syncState);
  const syncState = saveStatus === 'synced' ? projectSync : saveStatus;
  const saveFailed = tx('保存失败', 'Save failed');
  const jobs = useAppStore((s) => s.jobs);
  const agentTasks = useAppStore((s) => s.agentTasks);
  const openAgentTask = useAppStore((s) => s.openAgentTask);
  const stopAgentSession = useAppStore((s) => s.stopAgentSession);
  const accountStatus = useAppStore((s) => s.accountStatus);
  const agentDock = useAppStore((s) => s.agentDock);
  const canUndo = useAppStore((s) => s.canUndo);
  const canRedo = useAppStore((s) => s.canRedo);

  const updateProject = useAppStore((s) => s.updateProject);
  const createCanvas = useAppStore((s) => s.createCanvas);
  const deleteCanvas = useAppStore((s) => s.deleteCanvas);
  const undo = useAppStore((s) => s.undo);
  const redo = useAppStore((s) => s.redo);
  const cancelJob = useAppStore((s) => s.cancelJob);
  const saveTemplate = useAppStore((s) => s.saveTemplate);
  const setAgentDock = useAppStore((s) => s.setAgentDock);
  const openModal = useAppStore((s) => s.openModal);
  const refreshAccount = useAppStore((s) => s.refreshAccount);
  const selectOpenDesignWorkspace = useAppStore((s) => s.selectOpenDesignWorkspace);
  const loginOpenDesign = useAppStore((s) => s.loginOpenDesign);
  const logoutOpenDesign = useAppStore((s) => s.logoutOpenDesign);
  const pushToast = useAppStore((s) => s.pushToast);

  const [titleDraft, setTitleDraft] = useState(project?.name ?? '');
  const [canvasMenuOpen, setCanvasMenuOpen] = useState(false);
  const [jobsMenuOpen, setJobsMenuOpen] = useState(false);
  const [billingMenuOpen, setBillingMenuOpen] = useState(false);
  const [billingBusy, setBillingBusy] = useState(false);
  const [saveTemplateOpen, setSaveTemplateOpen] = useState(false);
  const [templateName, setTemplateName] = useState('');
  const [templateDesc, setTemplateDesc] = useState('');
  const [row2El, setRow2El] = useState<HTMLDivElement | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PendingCanvasDelete | null>(null);
  const [deletingCanvas, setDeletingCanvas] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const deletingRef = useRef(false);
  const switcherBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    setTitleDraft(project?.name ?? '');
  }, [project?.id, project?.name]);

  useEffect(() => {
    if (!pendingDelete || deletingCanvas) return;
    const targetStillExists = Boolean(
      project &&
        project.id === pendingDelete.projectId &&
        (project.canvases ?? []).some((c) => c.id === pendingDelete.canvasId),
    );
    if (!targetStillExists) {
      setPendingDelete(null);
      setDeleteError(null);
    }
  }, [pendingDelete, deletingCanvas, project]);

  if (!project) return null;

  const canvases = project.canvases ?? [];
  const currentViewMode = parseWorkspacePath(location.pathname)?.viewMode ?? viewMode;
  const canvasNameCounts = new Map<string, number>();
  for (const c of canvases) {
    canvasNameCounts.set(c.name, (canvasNameCounts.get(c.name) ?? 0) + 1);
  }
  const cd = t.modals.canvasDelete;

  const handleCancelDelete = () => {
    if (deletingRef.current) return;
    setPendingDelete(null);
    setDeleteError(null);
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete || deletingRef.current) return;
    deletingRef.current = true;
    setDeletingCanvas(true);
    setDeleteError(null);
    const target = pendingDelete;
    try {
      const result = await deleteCanvas(target.projectId, target.canvasId, {
        silentError: true,
      });
      if (result.cancelled) {
        setPendingDelete(null);
        return;
      }
      if (!result.ok) {
        setDeleteError(result.error || cd.deleteErrorFallback);
        return;
      }
      setPendingDelete(null);
      setDeleteError(null);
      if (target.canvasId === activeCanvasId && result.activeCanvasId) {
        void navigate(buildWorkspacePath(target.projectId, currentViewMode, result.activeCanvasId), {
          replace: true,
        });
      }
    } finally {
      deletingRef.current = false;
      setDeletingCanvas(false);
    }
  };
  const activeJobs = jobs.filter((j) => j.status === 'running' || j.status === 'queued');
  const activeAgentTasks = agentTasks.filter((t) => t.state === 'running' || t.state === 'waiting');
  const totalRunningCount = activeJobs.length + activeAgentTasks.length;

  const commitTitle = () => {
    const trimmed = titleDraft.trim();
    if (trimmed && trimmed !== project.name) {
      void updateProject(project.id, { name: trimmed });
    } else {
      setTitleDraft(project.name);
    }
  };

  const isZh = locale === 'zh-CN';
  const avatarInitial = accountStatus?.signedIn
    ? (accountStatus.displayName || accountStatus.email || 'O').slice(0, 1).toUpperCase()
    : 'L';
  const syncLabel = syncState === 'error' ? t.workspace.syncFailed
    : syncState === 'syncing' ? t.workspace.syncing : t.workspace.synced;
  const jobsLabel = tx('任务队列', 'Jobs');
  const jobsTitle = totalRunningCount ? `${jobsLabel} (${totalRunningCount})` : jobsLabel;
  const scope = formatWorkspaceScope(accountStatus, isZh);
  const planLabel = formatPlanTierLabel(accountStatus?.plan ?? accountStatus?.billing?.planTier, isZh);
  const cloudBilling = accountStatus?.billing;
  const workspaces = accountStatus?.workspaces ?? [];
  const activeWorkspaceId =
    accountStatus?.workspaceId ??
    accountStatus?.activeWorkspace?.workspaceId ??
    workspaces[0]?.workspaceId ??
    '';
  const projectSpendUsd = project.totalCostUsd ?? 0;
  const avatarTitle = accountStatus?.signedIn
    ? `${accountStatus.email ?? accountStatus.displayName ?? 'OpenDesign'} · ${scope.displayName}${cloudBilling ? ` (${formatUsd(cloudBilling.balanceUsd)})` : ''}`
    : t.app.byokMode;

  return (
    <div
      ref={setRow2El}
      className="otv-row2"
      data-testid="canvas-sub-bar"
      style={hostChrome ? { height: 38, padding: '0 10px' } : undefined}
    >
      <div className="otv-row2-left">
        {!hostChrome && (
        <div
          className="otv-brand-emblem"
          title="OpenTV Studio"
          style={{ padding: 0, border: 'none', background: 'transparent', color: 'var(--otv-text-1)' }}
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="-16 -16 323 323"
            width={24}
            height={24}
            role="img"
            aria-label="OpenTV"
            style={{ display: 'block' }}
          >
            <path
              fillRule="evenodd"
              clipRule="evenodd"
              d="M145.5 0C225.857 0 291 65.1426 291 145.5C291 225.857 225.857 291 145.5 291H19.3581C8.64385 291 0.000681982 282.358 0.000616442 271.644C0.000417939 239.193 1.50624e-09 174.523 0 145.5C0 65.1426 65.1426 5.2069e-06 145.5 0ZM145.501 29.1004C81.2147 29.1004 29.1004 81.2147 29.1004 145.501C29.1005 209.786 81.2147 261.9 145.501 261.9C209.786 261.9 261.9 209.786 261.9 145.501C261.9 81.2147 209.786 29.1004 145.501 29.1004Z"
              fill="currentColor"
            />
            <path
              d="M116.4 92L199.6 139.5Q210 145.5 199.6 151.5L116.4 199Q106 205 106 193V98Q106 86 116.4 92Z"
              fill="currentColor"
            />
          </svg>
        </div>
        )}

        {hostChrome ? (
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--od-space-4)' }}>
            <SelectDropdown
              size="xs"
              variant="ghost"
              style={{ maxWidth: 180 }}
              menuStyle={{ maxWidth: 260 }}
              value={project.id}
              ariaLabel={tx('切换项目', 'Switch project')}
              onValueChange={(nextId) => {
                void navigate(buildWorkspacePath(nextId, viewMode));
              }}
              options={projects.map((p) => ({ value: p.id, label: p.name }))}
            />
            <IconButton
              type="button"
              variant="ghost"
              size="xs"
              title={tx('新建项目', 'New project')}
              aria-label={tx('新建项目', 'New project')}
              icon={<Plus size={13} aria-hidden="true" />}
              onClick={async () => {
                if (!await confirmCanvasLeave()) return;
                const created = await createProject({
                  name: tx('短剧画布 {0}', 'Drama Canvas {0}', [projects.length + 1]),
                  kind: 'short-drama',
                  aspectRatio: '9:16',
                });
                if (created) {
                  void navigate(buildWorkspacePath(created.id, viewMode, created.activeCanvasId));
                }
              }}
            />
          </div>
        ) : (
          <input
            className="otv-inline-title"
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={commitTitle}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
            }}
            aria-label="Project title"
            data-testid="project-title-input"
          />
        )}

        <Divider orientation="vertical" style={{ height: 14, margin: '0 var(--od-space-2)' }} />

        <div className="otv-canvas-tabs">
          {canvases.map((c) => {
            const isActive = c.id === activeCanvasId;
            const liveDoc = loadedCanvases[`${project.id}:${c.id}`];
            const displayNodeCount = liveDoc ? liveDoc.nodes.length : c.nodeCount;
            return (
              <Button
                key={c.id}
                type="button"
                variant="plain"
                className={cn('otv-canvas-tab', isActive && 'active')}
                onClick={() => void navigate(buildWorkspacePath(project.id, viewMode, c.id))}
              >
                <span>{c.name}</span>
                {typeof displayNodeCount === 'number' && (
                  <span className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>
                    {displayNodeCount}
                  </span>
                )}
              </Button>
            );
          })}
        </div>

        <IconButton
          type="button"
          variant="ghost"
          size="sm"
          onClick={async () => {
            const created = await createCanvas(project.id);
            if (created) {
              void navigate(buildWorkspacePath(project.id, viewMode, created.id));
            }
          }}
          title={t.workspace.addCanvas}
          aria-label={t.workspace.addCanvas}
          icon={<Plus size={15} aria-hidden="true" />}
          data-testid="add-canvas-btn"
        />

        <Popover open={canvasMenuOpen} onOpenChange={setCanvasMenuOpen}>
          <PopoverTrigger
            render={
              <IconButton
                ref={switcherBtnRef}
                type="button"
                variant="ghost"
                size="sm"
                title={tx('切换画布', 'Switch canvas')}
                aria-label={tx('切换画布', 'Switch canvas')}
                icon={<ChevronDown size={14} aria-hidden="true" />}
                data-testid="canvas-switcher-btn"
              />
            }
          />
          <PopoverContent
            placement="bottom-start"
            arrow={false}
            sideOffset={6}
            container={row2El}
            positionerClassName="otv-od-positioner"
            className="otv-popover otv-canvas-switcher-popover"
            data-testid="canvas-switcher-popover"
          >
            {canvases.map((c, idx) => {
              const isActive = c.id === activeCanvasId;
              const liveDoc = loadedCanvases[`${project.id}:${c.id}`];
              const displayNodeCount = liveDoc ? liveDoc.nodes.length : (c.nodeCount ?? 0);
              const hasDuplicateName = (canvasNameCounts.get(c.name) ?? 0) > 1;
              const positionIndex = idx + 1;
              const deleteAria = hasDuplicateName
                ? cd.deleteButtonDuplicateAria
                    .replace('{n}', String(positionIndex))
                    .replace('{name}', c.name)
                : cd.deleteButtonAria.replace('{name}', c.name);
              return (
                <div key={c.id} className="otv-form-row otv-canvas-switcher-row">
                  <Button
                    type="button"
                    variant="plain"
                    className={cn('otv-nav-item otv-canvas-switcher-item', isActive && 'active')}
                    data-testid={`canvas-menu-item-${c.id}`}
                    onClick={() => {
                      setCanvasMenuOpen(false);
                      void navigate(buildWorkspacePath(project.id, viewMode, c.id));
                    }}
                  >
                    <span className="otv-canvas-switcher-name-group">
                      <span className="otv-tab-label">{c.name}</span>
                      {hasDuplicateName && (
                        <span className="otv-canvas-switcher-ordinal">#{positionIndex}</span>
                      )}
                    </span>
                    <span className="otv-canvas-switcher-meta">
                      {isActive && (
                        <span className="otv-canvas-switcher-active-pill">
                          {cd.activeRowBadge}
                        </span>
                      )}
                      <span className="otv-canvas-switcher-count">{displayNodeCount}</span>
                    </span>
                  </Button>
                  {canvases.length > 1 && (
                    <IconButton
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => {
                        setCanvasMenuOpen(false);
                        setDeleteError(null);
                        setPendingDelete({
                          projectId: project.id,
                          canvasId: c.id,
                          name: c.name,
                          positionIndex,
                          nodeCount: displayNodeCount,
                          isActive,
                          hasDuplicateName,
                        });
                      }}
                      title={deleteAria}
                      aria-label={deleteAria}
                      data-testid={`delete-canvas-btn-${c.id}`}
                      icon={<Trash2 size={13} aria-hidden="true" />}
                    />
                  )}
                </div>
              );
            })}
            <Divider hairline="subtle" className="my-1" />
            <Button
              type="button"
              variant="plain"
              className="otv-nav-item"
              onClick={async () => {
                setCanvasMenuOpen(false);
                const created = await createCanvas(project.id);
                if (created) {
                  void navigate(buildWorkspacePath(project.id, viewMode, created.id));
                }
              }}
            >
              <Plus size={14} aria-hidden="true" />
              <span>{t.workspace.addCanvas}</span>
            </Button>
          </PopoverContent>
        </Popover>
      </div>

      <div className="otv-row2-right">
        <IconButton
          type="button"
          variant="ghost"
          size="sm"
          disabled={!canUndo}
          onClick={undo}
          title={`${t.workspace.undo} (Cmd/Ctrl+Z)`}
          aria-label={t.workspace.undo}
          icon={<Undo2 size={14} aria-hidden="true" />}
          data-testid="undo-btn"
        />

        <IconButton
          type="button"
          variant="ghost"
          size="sm"
          disabled={!canRedo}
          onClick={redo}
          title={`${t.workspace.redo} (Cmd/Ctrl+Shift+Z)`}
          aria-label={t.workspace.redo}
          icon={<Redo2 size={14} aria-hidden="true" />}
          data-testid="redo-btn"
        />

        {saveStatus === 'error' ? (
          <Button
            type="button"
            variant="plain"
            className="otv-badge otv-badge-danger otv-subbar-sync-pill"
            data-testid="retry-canvas-save"
            onClick={() => void flushCanvasSaves()}
          >
            {saveFailed} · {tx('重试', 'Retry')}
          </Button>
        ) : (
          <span
            className={`otv-badge otv-hide-compact otv-subbar-sync-pill ${syncState === 'synced' ? 'otv-badge-success' : syncState === 'syncing' ? 'otv-badge-warning' : 'otv-badge-danger'}`}
            role="status"
            aria-label={syncLabel}
            data-icon-tooltip={syncLabel}
            title={project.rootDir}
          >
            <Badge
              dot
              size="sm"
              variant={syncState === 'synced' ? 'success' : syncState === 'syncing' ? 'warning' : 'danger'}
            />
            <span className="otv-hide-label-md">{syncLabel}</span>
          </span>
        )}

        <Popover open={jobsMenuOpen} onOpenChange={setJobsMenuOpen}>
          <PopoverTrigger
            render={
              <Button
                type="button"
                variant="plain"
                className={cn('otv-badge otv-subbar-jobs-pill', totalRunningCount > 0 && 'otv-badge-accent')}
                style={{ cursor: 'pointer', height: 28 }}
                title={jobsTitle}
                aria-label={jobsTitle}
              >
                <Activity size={12} aria-hidden="true" />
                <span className="otv-hide-label-md">
                  {totalRunningCount > 0 ? t.workspace.runningJobs : jobsLabel}
                </span>
                {totalRunningCount > 0 && (
                  <Badge count={totalRunningCount} variant="brand" size="sm" />
                )}
              </Button>
            }
          />
          <PopoverContent
            placement="bottom-end"
            arrow={false}
            sideOffset={6}
            container={row2El}
            positionerClassName="otv-od-positioner"
            className="otv-popover"
            style={{
              width: 'min(320px, calc(100vw - 24px))',
              maxHeight: 340,
              overflowY: 'auto',
              padding: 'var(--od-space-10)',
              display: 'flex',
              flexDirection: 'column',
              gap: 'var(--od-space-6)',
            }}
          >
            {agentTasks.length > 0 && (
              <>
                <PopoverTitle style={{ fontSize: 'var(--od-text-sm)' }}>
                  {tx('Agent 任务', 'Agent Tasks')}
                </PopoverTitle>
                {agentTasks.slice(0, 5).map((task) => (
                  <div
                    key={`${task.projectId}:${task.id}`}
                    style={{
                      padding: 'var(--od-space-8) var(--od-space-10)',
                      borderRadius: 'var(--otv-radius-sm)',
                      background: 'var(--otv-surface-2)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 'var(--od-space-6)',
                    }}
                  >
                    <Button
                      type="button"
                      variant="plain"
                      style={{
                        flex: 1,
                        minWidth: 0,
                        textAlign: 'left',
                        padding: 0,
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'flex-start',
                        gap: 'var(--od-space-2)',
                      }}
                      onClick={() => {
                        setJobsMenuOpen(false);
                        void openAgentTask(task.projectId, task.id);
                      }}
                    >
                      <span
                        style={{
                          fontWeight: 600,
                          fontSize: 'var(--od-text-sm)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          maxWidth: '100%',
                        }}
                      >
                        {task.title}
                      </span>
                      <span className="otv-muted" style={{ fontSize: 'var(--od-text-xs)' }}>
                        {task.projectName ? `${task.projectName} · ` : ''}
                        {task.agentId} · {task.state}
                      </span>
                    </Button>
                    {task.state === 'running' && (
                      <IconButton
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => void stopAgentSession(task.projectId, task.id)}
                        title={tx('停止 Agent 任务', 'Stop Agent task')}
                        aria-label={tx('停止 Agent 任务', 'Stop Agent task')}
                        icon={<X size={12} aria-hidden="true" />}
                      />
                    )}
                  </div>
                ))}
              </>
            )}

            <PopoverTitle style={{ fontSize: 'var(--od-text-sm)' }}>
              {tx('生成与渲染队列', 'Render Jobs')}
            </PopoverTitle>
            {jobs.length === 0 ? (
              <div
                className="otv-subtle"
                style={{ padding: 'var(--od-space-6) var(--od-space-2)', fontSize: 'var(--od-text-sm)' }}
              >
                {t.app.empty}
              </div>
            ) : (
              jobs.slice(0, 8).map((j) => (
                <div
                  key={j.id}
                  style={{
                    padding: 'var(--od-space-8) var(--od-space-10)',
                    borderRadius: 'var(--otv-radius-sm)',
                    background: 'var(--otv-surface-2)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 'var(--od-space-4)',
                  }}
                >
                  <div className="otv-form-row">
                    <span style={{ fontWeight: 600, fontSize: 'var(--od-text-sm)' }}>{j.kind.toUpperCase()}</span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-4)' }}>
                      <span className="otv-badge">{j.status} · {j.progress}%</span>
                      {(j.status === 'running' || j.status === 'queued') && (
                        <IconButton
                          type="button"
                          variant="ghost"
                          size="xs"
                          onClick={() => void cancelJob(j.id)}
                          title={t.workspace.cancelJob}
                          aria-label={t.workspace.cancelJob}
                          icon={<X size={12} aria-hidden="true" />}
                          data-testid={`cancel-job-${j.id}`}
                        />
                      )}
                    </div>
                  </div>
                  {j.message && <span className="otv-muted" style={{ fontSize: 'var(--od-text-xs)' }}>{j.message}</span>}
                </div>
              ))
            )}
          </PopoverContent>
        </Popover>

        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="otv-btn-gold otv-hide-compact otv-subbar-icon-pill"
          icon={<Gem size={14} aria-hidden="true" />}
          onClick={() => openModal('pricing', undefined, 'canvas_header_pricing')}
          title={t.workspace.openMembership}
          aria-label={t.workspace.openMembership}
          data-testid="open-pricing-btn"
        >
          <span className="otv-hide-label-md">{t.workspace.openMembership}</span>
        </Button>

        <Button
          type="button"
          variant="plain"
          className="otv-badge otv-badge-cyan otv-hide-tablet otv-subbar-icon-pill"
          style={{ height: 28, cursor: 'pointer' }}
          onClick={() => openModal('settings', 'models')}
          title={t.settings.modelManager}
          aria-label={t.settings.modelManager}
        >
          <Sparkles size={12} aria-hidden="true" />
          <span className="otv-hide-label-md">{t.workspace.budgetBadge}</span>
        </Button>

        <Popover open={billingMenuOpen} onOpenChange={setBillingMenuOpen}>
          <PopoverTrigger
            render={
              <Button
                type="button"
                variant="plain"
                className={cn(
                  'otv-badge otv-badge-btn otv-hide-narrow',
                  accountStatus?.signedIn && scope.isTeam && 'otv-badge-accent',
                )}
                style={{ height: 28, cursor: 'pointer' }}
                data-testid="canvas-cost-pill"
                title={
                  accountStatus?.signedIn && cloudBilling
                    ? tx('OpenDesign 云端余额（{0}：{1} {2}）· 本项目预估花费 {3}', 'OpenDesign Cloud Balance ({0}: {1} {2}) · Est. project spend {3}', [scope.kindLabel, scope.displayName, formatUsd(cloudBilling.balanceUsd), formatUsd(projectSpendUsd)])
                    : tx('本项目本地估算花费 {0}（非云端余额）', 'Estimated local project spend {0} (not cloud balance)', [formatUsd(projectSpendUsd)])
                }
                aria-label={
                  accountStatus?.signedIn && cloudBilling
                    ? tx('查看 OpenDesign 云端余额与工作区', 'Inspect OpenDesign cloud balance and workspace')
                    : tx('查看本项目预估花费', 'Inspect estimated project spend')
                }
              >
                {accountStatus?.signedIn && cloudBilling ? (
                  <>
                    <Wallet size={12} aria-hidden="true" />
                    <span
                      style={{
                        maxWidth: 96,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {scope.isTeam ? scope.shortBadge : tx('余额', 'Bal')}
                    </span>
                    <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                      {formatCompactUsd(cloudBilling.balanceUsd)}
                    </span>
                  </>
                ) : (
                  <>
                    <DollarSign size={12} aria-hidden="true" />
                    <span>{tx('项目估算', 'Est.')}</span>
                    <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                      {projectSpendUsd.toFixed(4)}
                    </span>
                  </>
                )}
              </Button>
            }
          />
          <PopoverContent
            placement="bottom-end"
            arrow={false}
            sideOffset={6}
            container={row2El}
            positionerClassName="otv-od-positioner"
            className="otv-popover"
            data-testid="canvas-billing-popover"
            style={{
              width: 'min(320px, calc(100vw - 24px))',
              padding: 'var(--od-space-12)',
              display: 'flex',
              flexDirection: 'column',
              gap: 'var(--od-space-10)',
            }}
          >
            {accountStatus?.signedIn && (
              <>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--od-space-8)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-6)', minWidth: 0 }}>
                    <PopoverTitle style={{ fontSize: 'var(--od-text-sm)' }}>
                      {tx('OpenDesign 云端余额', 'OpenDesign Cloud Balance')}
                    </PopoverTitle>
                    {planLabel && <span className="otv-badge">{planLabel}</span>}
                  </div>
                  <IconButton
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={billingBusy}
                    data-testid="canvas-refresh-balance-btn"
                    title={tx('刷新工作区与余额', 'Refresh workspace & balance')}
                    aria-label={tx('刷新工作区与余额', 'Refresh workspace & balance')}
                    icon={<RefreshCw size={12} aria-hidden="true" />}
                    onClick={async () => {
                      setBillingBusy(true);
                      await refreshAccount(true);
                      setBillingBusy(false);
                    }}
                  />
                </div>

                <div
                  style={{
                    padding: 'var(--od-space-10)',
                    borderRadius: 'var(--otv-radius-sm)',
                    background: 'var(--otv-surface-2)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 'var(--od-space-6)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--od-space-8)' }}>
                    <span
                      className={scope.isTeam ? 'otv-badge otv-badge-accent' : 'otv-badge'}
                      data-testid="canvas-popover-workspace-badge"
                    >
                      <Building2 size={11} aria-hidden="true" />
                      <span>
                        {scope.isTeam
                          ? tx('团队 · {0}', 'Team · {0}', [scope.displayName])
                          : scope.kindLabel}
                      </span>
                    </span>
                    <span
                      data-testid="canvas-popover-cloud-balance"
                      style={{
                        fontSize: 'var(--od-text-lg)',
                        fontWeight: 600,
                        fontVariantNumeric: 'tabular-nums',
                        color: 'var(--otv-text-1)',
                      }}
                    >
                      {cloudBilling ? formatUsd(cloudBilling.balanceUsd) : '—'}
                    </span>
                  </div>
                  <div className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>
                    {cloudBilling
                      ? cloudBilling.subscriptionCreditsUsd !== undefined ||
                        cloudBilling.rechargeCreditsUsd !== undefined
                        ? tx('套餐 {0} · 非订阅/充值 {1}', 'Plan {0} · Credits {1}', [formatUsd(cloudBilling.subscriptionCreditsUsd ?? 0), formatUsd(cloudBilling.rechargeCreditsUsd ?? 0)])
                        : tx('当前扣费归属：{0}「{1}」', 'Billed to: {0} “{1}”', [scope.kindLabel, scope.displayName])
                      : tx('云端余额暂未同步，请点击右上角刷新重试', 'Cloud balance unavailable — click refresh to retry')}
                  </div>

                  {workspaces.length > 1 && (
                    <SelectDropdown
                      size="md"
                      placement="bottom-start"
                      disabled={billingBusy}
                      value={activeWorkspaceId}
                      testId="canvas-workspace-select"
                      ariaLabel={tx('切换计费工作区', 'Switch billing workspace')}
                      onValueChange={async (nextWorkspaceId) => {
                        if (!nextWorkspaceId || nextWorkspaceId === activeWorkspaceId) return;
                        setBillingBusy(true);
                        const updated = await selectOpenDesignWorkspace(nextWorkspaceId);
                        setBillingBusy(false);
                        if (updated) {
                          const nextScope = formatWorkspaceScope(updated, isZh);
                          const balText = updated.billing
                            ? ` (${formatUsd(updated.billing.balanceUsd)})`
                            : '';
                          pushToast(
                            tx('已切换至{0}「{1}」{2}', 'Switched to {0}: {1}{2}', [nextScope.kindLabel, nextScope.displayName, balText]),
                            'success',
                          );
                        }
                      }}
                      options={workspaces.map((ws) => ({
                        value: ws.workspaceId,
                        label: formatWorkspaceOptionLabel(ws, isZh),
                      }))}
                    />
                  )}
                </div>

                <Divider hairline="subtle" />
              </>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-4)' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--od-space-8)' }}>
                <span style={{ fontSize: 'var(--od-text-sm)', fontWeight: 500 }}>
                  {tx('本项目预估花费', 'Project spend (local est.)')}
                </span>
                <span
                  data-testid="canvas-popover-project-spend"
                  style={{
                    fontSize: 'var(--od-text-sm)',
                    fontWeight: 600,
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {formatUsd(projectSpendUsd)}
                </span>
              </div>
              <span className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>
                {tx('根据当前项目画布节点模型估算累计，与 OpenDesign 云端实时余额独立统计。', 'Estimated from local canvas node runs, tracked separately from cloud balance.')}
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-6)' }}>
              <Button
                type="button"
                variant="secondary"
                size="md"
                style={{ flex: 1 }}
                onClick={() => {
                  setBillingMenuOpen(false);
                  openModal('settings', 'usage');
                }}
              >
                <span>{tx('订阅与用量', 'Usage & billing')}</span>
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="md"
                style={{ flex: 1 }}
                onClick={() => {
                  setBillingMenuOpen(false);
                  openModal('settings', 'account');
                }}
              >
                <span>{tx('账号与工作区', 'Account')}</span>
              </Button>
            </div>
          </PopoverContent>
        </Popover>

        {!hostChrome && agentDock === 'closed' && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            icon={<Bot size={14} aria-hidden="true" />}
            onClick={() => setAgentDock('sidebar')}
            title={tx('打开 Agent 导演助手', 'Open Super Agent')}
            aria-label={tx('打开 Agent 导演助手', 'Open Super Agent')}
            data-testid="reopen-agent-btn"
          >
            <span className="otv-hide-compact">Agent</span>
          </Button>
        )}

        {!hostChrome && !accountStatus?.signedIn && (
          <Button
            type="button"
            variant="secondary"
            size="md"
            icon={<LogIn size={13} aria-hidden="true" />}
            aria-label={tx('登录', 'Sign in')}
            data-testid="canvas-header-signin-btn"
            onClick={() => void loginOpenDesign({ hookId: 'canvas_avatar_signin' })}
          >
            <span className="otv-hide-compact">{tx('登录', 'Sign in')}</span>
          </Button>
        )}

        {!hostChrome && (
        <Dropdown>
          <DropdownTrigger
            render={
              <Avatar
                interactive
                size={28}
                variant="accent"
                fallback={avatarInitial}
                title={avatarTitle}
                data-icon-tooltip={t.workspace.accountMenu}
                aria-label={t.workspace.accountMenu}
              />
            }
          />
          <DropdownContent
            placement="bottom-end"
            positionerClassName="otv-od-positioner"
            style={{ width: 240 }}
          >
            <div style={{ padding: 'var(--od-space-6) var(--od-space-8)' }}>
              <div style={{ fontWeight: 600, fontSize: 'var(--od-text-sm)' }}>
                {accountStatus?.signedIn
                  ? accountStatus.displayName || accountStatus.email
                  : t.app.byokMode}
              </div>
              <div className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>
                {accountStatus?.signedIn ? accountStatus.email : 'AtlasCloud / Local Keys'}
              </div>
              {accountStatus?.signedIn && (
                <div className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)', marginTop: 'var(--od-space-2)' }}>
                  {scope.isTeam
                    ? `${tx('团队', 'Team')} · ${scope.displayName}`
                    : scope.kindLabel}
                  {cloudBilling ? ` · ${formatUsd(cloudBilling.balanceUsd)}` : ''}
                </div>
              )}
            </div>
            <DropdownSeparator />
            <DropdownItem
              icon={<Building2 size={14} aria-hidden="true" />}
              onClick={() => openModal('settings', 'account')}
            >
              {tx('账号与工作区', 'Account & workspace')}
            </DropdownItem>
            <DropdownItem
              icon={<Settings size={14} aria-hidden="true" />}
              onClick={() => openModal('settings', 'models')}
            >
              {t.app.settings}
            </DropdownItem>
            {accountStatus?.signedIn ? (
              <DropdownItem
                icon={<LogOut size={14} aria-hidden="true" />}
                onClick={() => void logoutOpenDesign()}
              >
                {t.app.signOut}
              </DropdownItem>
            ) : (
              <DropdownItem
                icon={<LogIn size={14} aria-hidden="true" />}
                onClick={() => void loginOpenDesign({ hookId: 'canvas_avatar_signin' })}
              >
                {t.app.signIn}
              </DropdownItem>
            )}
          </DropdownContent>
        </Dropdown>
        )}

        <div className="otv-hide-narrow">
          <Popover
            open={saveTemplateOpen}
            onOpenChange={(nextOpen) => {
              if (nextOpen) {
                setTemplateName(`${project.name} 模板`);
                setTemplateDesc(project.description ?? '');
              }
              setSaveTemplateOpen(nextOpen);
            }}
          >
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  icon={<BookmarkPlus size={14} aria-hidden="true" />}
                  data-testid="save-template-btn"
                >
                  <span>{t.workspace.saveTemplate}</span>
                </Button>
              }
            />
            <PopoverContent
              placement="bottom-end"
              arrow={false}
              sideOffset={6}
              container={row2El}
              positionerClassName="otv-od-positioner"
              className="otv-popover"
              style={{
                width: 'min(260px, calc(100vw - 24px))',
                padding: 'var(--od-space-10)',
                display: 'flex',
                flexDirection: 'column',
                gap: 'var(--od-space-8)',
              }}
            >
              <PopoverTitle style={{ fontSize: 'var(--od-text-sm)' }}>{t.workspace.saveTemplate}</PopoverTitle>
              <input
                className="otv-input"
                value={templateName}
                onChange={(e) => setTemplateName(e.target.value)}
                placeholder={tx('模板名称', 'Template name')}
              />
              <input
                className="otv-input"
                value={templateDesc}
                onChange={(e) => setTemplateDesc(e.target.value)}
                placeholder={tx('简短描述（可选）', 'Short description (optional)')}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--od-space-6)' }}>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setSaveTemplateOpen(false)}
                >
                  {t.app.cancel}
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  className="otv-btn-primary"
                  onClick={async () => {
                    if (!templateName.trim()) return;
                    await saveTemplate({
                      name: templateName.trim(),
                      description: templateDesc.trim() || undefined,
                      category: project.kind === 'comic-drama' ? 'comic-drama' : 'short-drama',
                    });
                    setSaveTemplateOpen(false);
                  }}
                >
                  {t.app.save}
                </Button>
              </div>
            </PopoverContent>
          </Popover>
        </div>

        {!hostChrome && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            icon={<Share2 size={14} aria-hidden="true" />}
            onClick={() => openModal('export', 'bundle')}
            title={t.workspace.shareBundle}
            aria-label={t.workspace.shareBundle}
            data-testid="share-bundle-btn"
          >
            <span className="otv-hide-tablet">{t.workspace.shareBundle}</span>
          </Button>
        )}

        <Button
          type="button"
          variant="primary"
          size={hostChrome ? 'xs' : 'sm'}
          icon={<Download size={14} aria-hidden="true" />}
          onClick={() => openModal('export', 'video')}
          title={t.workspace.exportSettings}
          aria-label={t.workspace.exportSettings}
          data-testid="export-settings-btn"
        >
          <span className="otv-hide-compact">{hostChrome ? (tx('导出', 'Export')) : t.workspace.exportSettings}</span>
        </Button>
      </div>

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title={cd.title}
        details={
          pendingDelete ? (
            <div
              className="otv-canvas-delete-summary"
              data-testid="delete-canvas-confirm-summary"
            >
              <div className="otv-canvas-delete-summary-head">
                <span className="otv-canvas-delete-name">{pendingDelete.name}</span>
                {pendingDelete.isActive && (
                  <span className="otv-canvas-switcher-active-pill">{cd.activeBadge}</span>
                )}
              </div>
              <div className="otv-canvas-delete-meta">
                <span>
                  {pendingDelete.nodeCount === 0
                    ? cd.emptyCanvasCount
                    : pendingDelete.nodeCount === 1
                      ? cd.nodeCountSingle
                      : cd.nodeCountPlural.replace('{count}', String(pendingDelete.nodeCount))}
                </span>
                {pendingDelete.hasDuplicateName && (
                  <>
                    <span className="otv-canvas-delete-meta-sep" aria-hidden="true">
                      ·
                    </span>
                    <span>
                      {cd.tabOrderLabel.replace('{n}', String(pendingDelete.positionIndex))}
                    </span>
                  </>
                )}
              </div>
              {pendingDelete.hasDuplicateName && (
                <p className="otv-canvas-delete-note">
                  {cd.duplicateHint.replace('{n}', String(pendingDelete.positionIndex))}
                </p>
              )}
              {pendingDelete.isActive && (
                <p className="otv-canvas-delete-note">{cd.switchActiveNotice}</p>
              )}
            </div>
          ) : null
        }
        description={
          pendingDelete
            ? pendingDelete.nodeCount === 0
              ? cd.impactEmpty
              : pendingDelete.nodeCount === 1
                ? cd.impactWithSingleNode
                : cd.impactWithNodes.replace('{count}', String(pendingDelete.nodeCount))
            : ''
        }
        error={deleteError}
        confirmLabel={deleteError ? cd.retryAction : cd.confirmAction}
        loadingLabel={cd.deleting}
        cancelLabel={t.app.cancel}
        closeLabel={t.app.close}
        confirmVariant="danger"
        loading={deletingCanvas}
        testId="delete-canvas-confirm-dialog"
        popupAttrs={pendingDelete ? { 'data-canvas-id': pendingDelete.canvasId } : undefined}
        finalFocusRef={switcherBtnRef}
        onConfirm={() => void handleConfirmDelete()}
        onCancel={handleCancelDelete}
      />
    </div>
  );
}
