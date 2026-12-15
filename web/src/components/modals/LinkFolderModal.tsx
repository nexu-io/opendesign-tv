import { useState } from 'react';
import { FolderOpen, X } from 'lucide-react';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { useNavigate } from 'react-router';
import { buildWorkspacePath } from '../../router/paths';
import { confirmCanvasLeave, useAppStore, useI18n } from '../../store/useAppStore';

import { tx } from '@/i18n/runtime';
declare global {
  interface Window {
    __OPENTV_DESKTOP__?: {
      selectFolder?: () => Promise<string | null>;
    };
    opentvDesktop?: {
      selectFolder?: () => Promise<string | null>;
    };
  }
}

export function LinkFolderModal() {
  const t = useI18n();
  const navigate = useNavigate();
  const locale = useAppStore((s) => s.locale);
  const linkLocalFolder = useAppStore((s) => s.linkLocalFolder);
  const closeModal = useAppStore((s) => s.closeModal);
  const pushToast = useAppStore((s) => s.pushToast);

  const [rootDir, setRootDir] = useState('');
  const [name, setName] = useState('');
  const [loading, setLoading] = useState(false);

  const selectFolderFn = window.__OPENTV_DESKTOP__?.selectFolder ?? window.opentvDesktop?.selectFolder;

  const handleBrowse = async () => {
    const picked = await selectFolderFn?.();
    if (picked) {
      setRootDir(picked);
      if (!name) {
        const parts = picked.split(/[/\\]/).filter(Boolean);
        setName(parts[parts.length - 1] ?? '');
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rootDir.trim() || !await confirmCanvasLeave()) return;
    setLoading(true);
    try {
      const linked = await linkLocalFolder(rootDir.trim(), name.trim() || undefined);
      const cid =
        useAppStore.getState().activeCanvasId ?? linked.activeCanvasId ?? linked.canvases?.[0]?.id;
      closeModal();
      void navigate(buildWorkspacePath(linked.id, 'canvas', cid));
      pushToast(tx('已关联本地文件夹', 'Local folder linked'), 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Failed to link folder', 'error');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="otv-modal-backdrop" onClick={closeModal} data-testid="link-folder-modal">
      <div className="otv-modal otv-modal-sm" onClick={(e) => e.stopPropagation()}>
        <div className="otv-modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <FolderOpen size={16} />
            <h2 className="otv-modal-title">{t.modals.linkFolderTitle}</h2>
          </div>
          <IconButton
            type="button"
            variant="ghost"
            size="xs"
            aria-label={tx('关闭', 'Close')}
            icon={<X size={16} aria-hidden="true" />}
            onClick={closeModal}
          />
        </div>

        <form onSubmit={(e) => void handleSubmit(e)}>
          <div className="otv-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div className="otv-form-stack">
              <label className="otv-muted" style={{ fontSize: 12 }}>
                {tx('本地文件夹绝对路径', 'Absolute Folder Path')}
              </label>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  className="otv-input"
                  style={{ flex: 1 }}
                  value={rootDir}
                  onChange={(e) => setRootDir(e.target.value)}
                  placeholder="/Users/you/Projects/my-short-drama"
                  required
                />
                {typeof selectFolderFn === 'function' && (
                  <Button type="button" variant="secondary" size="sm" onClick={() => void handleBrowse()}>
                    {tx('选择...', 'Browse...')}
                  </Button>
                )}
              </div>
            </div>

            <div className="otv-form-stack">
              <label className="otv-muted" style={{ fontSize: 12 }}>
                {tx('项目显示名称（可选）', 'Project Name (optional)')}
              </label>
              <input
                className="otv-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={tx('默认使用文件夹名称', 'Defaults to folder name')}
              />
            </div>
          </div>

          <div className="otv-modal-footer">
            <Button type="button" variant="secondary" size="sm" onClick={closeModal}>
              {t.app.cancel}
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              loading={loading}
              disabled={!rootDir.trim()}
            >
              {loading ? t.app.loading : t.app.confirm}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
