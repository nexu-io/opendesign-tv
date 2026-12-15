import { createContext, useContext, useEffect, useEffectEvent, useState, type ReactNode } from 'react';
import { ChevronDown, FolderOpen, GitBranch, Plus } from 'lucide-react';
import {
  Dropdown,
  DropdownContent,
  DropdownGroup,
  DropdownGroupLabel,
  DropdownItem,
  DropdownSeparator,
  DropdownTrigger,
} from 'open-design-ui/dropdown';
import { IconButton } from 'open-design-ui/icon-button';
import { useNavigate } from 'react-router';
import { buildWorkspacePath } from '../../router/paths';
import { projectShortcut } from '../../utils/projectShortcuts';
import { confirmCanvasLeave, useAppStore, useI18n } from '../../store/useAppStore';

import { tx } from '@/i18n/runtime';
function useProjectActionState() {
  const navigate = useNavigate();
  const locale = useAppStore((s) => s.locale);
  const projects = useAppStore((s) => s.projects);
  const createProject = useAppStore((s) => s.createProject);
  const projectsLoaded = useAppStore((s) => s.projectsLoaded);
  const pushToast = useAppStore((s) => s.pushToast);
  const [creating, setCreating] = useState(false);
  const [openingCaseId, setOpeningCaseId] = useState<string | null>(null);
  const busy = creating || openingCaseId !== null || !projectsLoaded;

  const navigateToProject = (projectId: string, canvasId?: string | null) => {
    const proj = projects.find((p) => p.id === projectId);
    const targetCanvas = canvasId ?? proj?.activeCanvasId ?? proj?.canvases?.[0]?.id;
    void navigate(buildWorkspacePath(projectId, 'canvas', targetCanvas));
  };

  const handleQuickNew = async () => {
    if (busy || !await confirmCanvasLeave()) return;
    setCreating(true);
    try {
      const num = projects.length + 1;
      const created = await createProject({
        name: tx('新建项目 {0}', 'Project {0}', [num]),
        kind: 'short-drama',
        aspectRatio: '9:16',
      });
      const cid = useAppStore.getState().activeCanvasId ?? created.activeCanvasId ?? created.canvases?.[0]?.id;
      void navigate(buildWorkspacePath(created.id, 'canvas', cid));
    } catch (err) {
      pushToast(err instanceof Error ? err.message : (tx('新建项目失败', 'Failed to create project')), 'error');
    } finally {
      setCreating(false);
    }
  };

  return { projects, busy, setCreating, openingCaseId, setOpeningCaseId, handleQuickNew, navigateToProject };
}

const ProjectActions = createContext<ReturnType<typeof useProjectActionState> | null>(null);

export function ProjectActionsProvider({ children }: { children: ReactNode }) {
  const actions = useProjectActionState();
  const onMenuAction = useEffectEvent((action: string) => {
    const store = useAppStore.getState();
    if (action === 'new-project') {
      store.closeModal();
      void actions.handleQuickNew();
    }
    if (action === 'link-folder') store.openModal('link-folder');
    if (action === 'open-settings') store.openSettings();
  });

  useEffect(() => {
    const desktop = (window as Window & {
      __OPENTV_DESKTOP__?: {
        platform?: string;
        subscribeMenuActions?: (callback: (action: string) => void) => () => void;
      };
    }).__OPENTV_DESKTOP__;
    const unsubscribe = desktop?.subscribeMenuActions?.((action) => onMenuAction(action));
    if (desktop?.platform !== 'win32' && desktop?.platform !== 'linux') return unsubscribe;

    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.ctrlKey) return;
      const action = projectShortcut(event, event.target as HTMLElement | null, useAppStore.getState(), document);
      if (!action) return;
      event.preventDefault();
      onMenuAction(action);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      unsubscribe?.();
    };
  }, []);

  return <ProjectActions.Provider value={actions}>{children}</ProjectActions.Provider>;
}

export function useProjectActions() {
  const actions = useContext(ProjectActions);
  if (!actions) throw new Error('Missing ProjectActionsProvider');
  return actions;
}

export function ProjectSwitcher() {
  const t = useI18n();
  const openModal = useAppStore((s) => s.openModal);
  const { projects, busy, handleQuickNew, navigateToProject } = useProjectActions();

  return (
    <Dropdown>
      <DropdownTrigger
        render={
          <IconButton
            type="button"
            variant="ghost"
            size="xs"
            aria-label={t.app.projectSwitcher}
            icon={<ChevronDown size={14} strokeWidth={1.7} aria-hidden="true" />}
            data-testid="tab-switcher-btn"
          />
        }
      />
      <DropdownContent
        placement="bottom-end"
        sideOffset={4}
        positionerClassName="otv-od-positioner"
        style={{ width: 240 }}
      >
        <DropdownItem
          disabled={busy}
          icon={<Plus size={14} aria-hidden="true" />}
          onClick={() => void handleQuickNew()}
        >
          {t.app.newProject}
        </DropdownItem>
        <DropdownItem
          icon={<FolderOpen size={14} aria-hidden="true" />}
          onClick={() => openModal('link-folder')}
        >
          {t.home.linkFolder}
        </DropdownItem>
        {projects.length > 0 && (
          <>
            <DropdownSeparator />
            <DropdownGroup>
              <DropdownGroupLabel>{t.home.recentProjects}</DropdownGroupLabel>
              {projects.slice(0, 8).map((p) => (
                <DropdownItem
                  key={p.id}
                  icon={<GitBranch size={13} aria-hidden="true" />}
                  onClick={() => navigateToProject(p.id)}
                >
                  <span className="otv-tab-label">{p.name}</span>
                </DropdownItem>
              ))}
            </DropdownGroup>
          </>
        )}
      </DropdownContent>
    </Dropdown>
  );
}
