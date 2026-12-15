import React, { useRef, useState } from 'react';
import type { NodeProps } from '@xyflow/react';
import { Loader2, Pause, Play, Scissors } from 'lucide-react';
import { Button } from 'open-design-ui/button';
import type { CanvasNodeData } from '@shared/types';
import { api } from '@/api/client';
import { useAppStore } from '@/store/useAppStore';
import { getMediaNodeDimensions, openMediaLightbox } from '@/utils/nodeVisuals';
import { NodeFrame } from './NodeFrame';
import { tx } from '@/i18n/runtime';

export const EditorNode: React.FC<NodeProps> = ({ id, data, selected }) => {
  const nodeData = data as CanvasNodeData;
  const locale = useAppStore((s) => s.locale);
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const canvas = useAppStore((s) => s.getActiveCanvas());
  const stitchCanvas = useAppStore((s) => s.stitchCanvas);
  const isZh = locale === 'zh-CN';

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [playing, setPlaying] = useState(false);

  const isRunning = nodeData.status === 'running' || nodeData.status === 'queued';

  const upstreamIds = new Set(
    (canvas?.edges ?? []).filter((e) => e.target === id).map((e) => e.source),
  );
  const upstreamNodes = (canvas?.nodes ?? []).filter((n) => upstreamIds.has(n.id));
  const clipAssets = upstreamNodes
    .filter((n) => n.type === 'video')
    .flatMap((n) => n.data.outputAssets ?? []);
  const audioAssets = upstreamNodes
    .filter((n) => n.type === 'audio')
    .flatMap((n) => n.data.outputAssets ?? []);

  const finalAsset = nodeData.outputAssets?.[0];
  const finalUrl = finalAsset
    ? api.getAssetFileUrl(activeProjectId, finalAsset)
    : '';

  const { width, cssAspect } = getMediaNodeDimensions(nodeData.aspectRatio);
  const trackSummary = tx('{0} 片段 · {1} 音轨', '{0} clips · {1} audio', [clipAssets.length, audioAssets.length]);

  const handleStitch = (e: React.MouseEvent) => {
    e.stopPropagation();
    void stitchCanvas({
      nodeId: id,
      clipPaths: clipAssets.map((a) => a.relativePath),
      audioPaths: audioAssets.map((a) => a.relativePath),
      aspectRatio: nodeData.aspectRatio ?? '9:16',
    });
  };

  const preview = () => {
    videoRef.current?.pause();
    openMediaLightbox({ kind: 'video', url: finalUrl, title: nodeData.label, subtitle: trackSummary });
  };

  return (
    <NodeFrame
      id={id}
      nodeType="editor"
      data={nodeData}
      selected={selected}
      onPreview={finalUrl ? preview : undefined}
      mediaFrameless
      widthOverride={Math.max(width, 288)}
    >
      {finalUrl ? (
        <div
          className="otv-media-stage otv-video-stage"
          style={{ aspectRatio: finalAsset?.width && finalAsset?.height ? `${finalAsset.width} / ${finalAsset.height}` : cssAspect }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            preview();
          }}
        >
          <video
            ref={videoRef}
            src={finalUrl}
            playsInline
            loop
            preload="metadata"
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onClick={(e) => {
              e.stopPropagation();
              const v = videoRef.current;
              if (!v) return;
              if (v.paused) void v.play().catch(() => {});
              else v.pause();
            }}
          />

          <div className="otv-video-hud nodrag" onClick={(e) => e.stopPropagation()}>
            <Button
              type="button"
              variant="plain"
              className="otv-video-hud-btn"
              onClick={(e) => {
                e.stopPropagation();
                const v = videoRef.current;
                if (!v) return;
                if (v.paused) void v.play().catch(() => {});
                else v.pause();
              }}
              aria-label={playing ? (tx('暂停', 'Pause')) : (tx('播放', 'Play'))}
            >
              {playing ? <Pause size={12} aria-hidden="true" /> : <Play size={12} aria-hidden="true" />}
            </Button>
            <span className="otv-video-hud-time" style={{ flex: 1 }}>
              {tx('成片已合成', 'Final Cut Ready')}
            </span>
            <Button
              type="button"
              variant="plain"
              className="otv-editor-hud-action"
              disabled={isRunning}
              onClick={handleStitch}
            >
              {isRunning ? <Loader2 size={11} className="otv-spin" /> : <Scissors size={11} aria-hidden="true" />}
              <span>{tx('重新合成', 'Re-stitch')}</span>
            </Button>
          </div>
        </div>
      ) : (
        <div className="otv-media-empty" style={{ aspectRatio: cssAspect }}>
          <Scissors size={22} strokeWidth={1.5} className="otv-subtle" />
          <div className="otv-media-empty-prompt">{trackSummary}</div>
          <Button
            type="button"
            variant="primary"
            size="sm"
            className="nodrag"
            loading={isRunning}
            icon={isRunning ? undefined : <Scissors size={13} aria-hidden="true" />}
            onClick={handleStitch}
          >
            <span>{tx('FFmpeg 合成成片', 'Stitch Final MP4')}</span>
          </Button>
        </div>
      )}
    </NodeFrame>
  );
};
