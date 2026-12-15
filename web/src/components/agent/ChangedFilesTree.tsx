import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, FileCode2, FileMinus2, FilePlus2, FolderOpen } from 'lucide-react';
import type { AgentFileOperation } from '@shared/agent-types';
import { useAppStore } from '@/store/useAppStore';
import { Button } from 'open-design-ui/button';
import { tx } from '@/i18n/runtime';

export interface ChangedFilesTreeProps {
  files: AgentFileOperation[];
  projectId: string;
  isZh?: boolean;
}

function actionIcon(action: AgentFileOperation['action']) {
  if (action === 'create') return <FilePlus2 size={13} className="otv-file-icon is-create" />;
  if (action === 'delete') return <FileMinus2 size={13} className="otv-file-icon is-delete" />;
  return <FileCode2 size={13} className="otv-file-icon is-edit" />;
}

export const ChangedFilesTree: React.FC<ChangedFilesTreeProps> = ({ files, projectId, isZh = true }) => {
  const openFilePreview = useAppStore((s) => s.openFilePreview);
  const [cardExpanded, setCardExpanded] = useState(files.length <= 4);
  const [openDiffPath, setOpenDiffPath] = useState<string | null>(null);

  const grouped = useMemo(() => {
    const map = new Map<string, AgentFileOperation[]>();
    for (const f of files) {
      const idx = f.path.lastIndexOf('/');
      const dir = idx > 0 ? f.path.slice(0, idx) : '.';
      const list = map.get(dir) ?? [];
      list.push(f);
      map.set(dir, list);
    }
    return Array.from(map.entries());
  }, [files]);

  const totals = useMemo(() => {
    let added = 0;
    let removed = 0;
    for (const f of files) {
      added += f.addedLines ?? 0;
      removed += f.removedLines ?? 0;
    }
    return { added, removed };
  }, [files]);

  if (!files.length) return null;

  return (
    <div className="otv-files-changed-card">
      <Button variant="plain"
        type="button"
        className="otv-files-changed-header"
        onClick={() => setCardExpanded((v) => !v)}
      >
        <span className="otv-files-changed-title">
          {cardExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <span>
            {tx('文件变更 ({0})', 'Changed Files ({0})', [files.length])}
          </span>
        </span>
        <span className="otv-files-changed-stats">
          {totals.added > 0 && <span className="is-add">+{totals.added}</span>}
          {totals.removed > 0 && <span className="is-del">-{totals.removed}</span>}
        </span>
      </Button>

      {cardExpanded && (
        <div className="otv-files-changed-body">
          {grouped.map(([dir, dirFiles]) => (
            <div key={dir} className="otv-files-dir-group">
              {dir !== '.' && (
                <div className="otv-files-dir-label">
                  <FolderOpen size={12} />
                  <span>{dir}</span>
                </div>
              )}
              {dirFiles.map((f) => {
                const base = dir === '.' ? f.path : f.path.slice(dir.length + 1);
                const showingDiff = openDiffPath === f.path && Boolean(f.diffPreview);
                return (
                  <div key={f.path} className="otv-files-item-wrap">
                    <div className="otv-files-item-row">
                      <Button variant="plain"
                        type="button"
                        className="otv-files-item-name"
                        onClick={() => openFilePreview(projectId, f.path, f.lineStart)}
                        title={f.path}
                      >
                        {actionIcon(f.action)}
                        <span className="otv-truncate">{base}</span>
                      </Button>
                      <span className="otv-files-item-actions">
                        {(f.addedLines || f.removedLines) ? (
                          <span className="otv-files-delta">
                            {f.addedLines ? <span className="is-add">+{f.addedLines}</span> : null}
                            {f.removedLines ? <span className="is-del">-{f.removedLines}</span> : null}
                          </span>
                        ) : null}
                        {f.diffPreview && (
                          <Button variant="plain"
                            type="button"
                            className="otv-mini-pill-btn"
                            onClick={() => setOpenDiffPath(showingDiff ? null : f.path)}
                          >
                            {showingDiff ? (tx('收起', 'Hide')) : 'Diff'}
                          </Button>
                        )}
                      </span>
                    </div>
                    {showingDiff && f.diffPreview && (
                      <pre className="otv-diff-preview">
                        {f.diffPreview.split('\n').map((line, idx) => {
                          const cls = line.startsWith('+')
                            ? 'is-add'
                            : line.startsWith('-')
                              ? 'is-del'
                              : line.startsWith('@@')
                                ? 'is-hunk'
                                : '';
                          return (
                            <div key={idx} className={`otv-diff-line ${cls}`}>
                              {line || ' '}
                            </div>
                          );
                        })}
                      </pre>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
