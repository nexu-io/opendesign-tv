import { useAppStore } from '@/store/useAppStore';
import React, { useEffect, useState } from 'react';
import RiDownload2Line from 'open-design-ui/icons/download-2-line';
import { ModalCloseButton } from '../common/ModalCloseButton';
import { useI18n } from '@/store/useI18n';
import type { MediaPreviewPayload } from '@/utils/nodeVisuals';

export const MediaLightbox: React.FC = () => {
  const t = useI18n();
  const [payload, setPayload] = useState<MediaPreviewPayload | null>(null);

  useEffect(() => {
    const onPreview = (ev: Event) => {
      const detail = (ev as CustomEvent<MediaPreviewPayload>).detail;
      if (detail?.url) {
        setPayload(detail);
      }
    };
    const { uiEvents } = useAppStore.getState();
    uiEvents.addEventListener('opentv:preview-media', onPreview);
    return () => uiEvents.removeEventListener('opentv:preview-media', onPreview);
  }, []);

  useEffect(() => {
    if (!payload) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setPayload(null);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [payload]);

  if (!payload) return null;

  return (
    <div
      className="otv-lightbox-backdrop"
      onClick={() => setPayload(null)}
      role="dialog"
      aria-modal="true"
      aria-label={payload.title ?? 'Media preview'}
    >
      <div className="otv-lightbox-shell" onClick={(e) => e.stopPropagation()}>
        <div className="otv-modal-header otv-lightbox-bar">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-2)', minWidth: 0 }}>
            <strong style={{ fontSize: 'var(--od-text-md)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {payload.title || 'Preview'}
            </strong>
            {payload.subtitle && (
              <span className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>
                {payload.subtitle}
              </span>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-6)', flexShrink: 0 }}>
            <a
              className="otv-btn"
              href={payload.url}
              download={payload.title ? `${payload.title}.${payload.kind === 'video' ? 'mp4' : 'png'}` : undefined}
              style={{ height: 30 }}
            >
              <RiDownload2Line size={13} />
              <span>{payload.kind === 'video' ? 'MP4' : 'PNG'}</span>
            </a>
            <ModalCloseButton onClick={() => setPayload(null)} aria-label={t.app.close} />
          </div>
        </div>

        <div className="otv-lightbox-stage">
          {payload.kind === 'video' ? (
            <video src={payload.url} controls autoPlay playsInline className="otv-lightbox-media" />
          ) : (
            <img src={payload.url} alt={payload.title ?? 'Preview'} className="otv-lightbox-media" />
          )}
        </div>
      </div>
    </div>
  );
};
