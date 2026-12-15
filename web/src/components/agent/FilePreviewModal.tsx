import React, { useEffect, useState } from 'react';
import { Check, Copy, FileText, Loader2, X } from 'lucide-react';
import { api } from '@/api/client';
import { useAppStore } from '@/store/useAppStore';
import { Button } from 'open-design-ui/button';
import { tx } from '@/i18n/runtime';

export const FilePreviewModal: React.FC<{ isZh?: boolean }> = ({ isZh = true }) => {
  const filePreview = useAppStore((s) => s.filePreview);
  const closeFilePreview = useAppStore((s) => s.closeFilePreview);

  const [loading, setLoading] = useState(false);
  const [content, setContent] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!filePreview) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setContent('');
    api
      .readProjectFileContent(filePreview.projectId, filePreview.path)
      .then((res) => {
        if (!cancelled) setContent(res.content);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : '读取文件失败');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [filePreview]);

  if (!filePreview) return null;

  const lines = content ? content.split('\n') : [];

  return (
    <div className="otv-file-modal-overlay" onClick={closeFilePreview}>
      <div className="otv-file-modal" onClick={(e) => e.stopPropagation()}>
        <div className="otv-file-modal-header">
          <div className="otv-file-modal-title otv-truncate">
            <FileText size={14} />
            <span className="otv-truncate">{filePreview.path}</span>
            {filePreview.line ? <span className="otv-file-line-tag">L{filePreview.line}</span> : null}
          </div>
          <div className="otv-file-modal-actions">
            {content && (
              <Button
                variant="secondary"
                size="sm"
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(content);
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 1400);
                }}
              >
                {copied ? <Check size={12} /> : <Copy size={12} />}
                <span>{copied ? (tx('已复制', 'Copied')) : tx('复制', 'Copy')}</span>
              </Button>
            )}
            <Button variant="plain" type="button" className="otv-icon-action" onClick={closeFilePreview}>
              <X size={15} />
            </Button>
          </div>
        </div>

        <div className="otv-file-modal-body">
          {loading ? (
            <div className="otv-file-modal-loading">
              <Loader2 size={18} className="otv-spin" />
              <span>{tx('加载文件内容...', 'Loading file...')}</span>
            </div>
          ) : error ? (
            <div className="otv-file-modal-error">{error}</div>
          ) : (
            <div className="otv-file-code-lines">
              {lines.map((lineText, idx) => {
                const ln = idx + 1;
                const isTarget = filePreview.line === ln;
                return (
                  <div key={ln} className={`otv-file-code-line ${isTarget ? 'is-highlight' : ''}`}>
                    <span className="otv-file-ln">{ln}</span>
                    <span className="otv-file-text">{lineText || ' '}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
