import React, { useRef, useState } from 'react';
import type { NodeProps } from '@xyflow/react';
import { Film, Pause, Play, Volume2, VolumeX } from 'lucide-react';
import { Button } from 'open-design-ui/button';
import { Slider } from 'open-design-ui/slider';
import type { CanvasNodeData } from '@shared/types';
import { api } from '@/api/client';
import { useAppStore } from '@/store/useAppStore';
import { formatShortModelName, getMediaNodeDimensions, openMediaLightbox } from '@/utils/nodeVisuals';
import { NodeFrame } from './NodeFrame';
import { tx } from '@/i18n/runtime';

function fmtSec(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

export const VideoNode: React.FC<NodeProps> = ({ id, data, selected }) => {
  const nodeData = data as CanvasNodeData;
  const locale = useAppStore((s) => s.locale);
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const models = useAppStore((s) => s.models);
  const isZh = locale === 'zh-CN';

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(nodeData.durationSec ?? 0);

  const output = nodeData.outputAssets?.[0];
  const videoUrl = output
    ? api.getAssetFileUrl(activeProjectId, output)
    : '';

  const { width, cssAspect } = getMediaNodeDimensions(nodeData.aspectRatio);
  const modelShort = formatShortModelName(nodeData.model, models);
  const previewSubtitle = [modelShort, nodeData.aspectRatio, nodeData.resolution?.toUpperCase(), nodeData.durationSec ? `${nodeData.durationSec}s` : '']
    .filter(Boolean)
    .join(' · ');

  const togglePlay = (e: React.MouseEvent) => {
    e.stopPropagation();
    const vid = videoRef.current;
    if (!vid) return;
    if (vid.paused) {
      void vid.play().catch(() => {});
    } else {
      vid.pause();
    }
  };

  const toggleMute = (e: React.MouseEvent) => {
    e.stopPropagation();
    const vid = videoRef.current;
    if (!vid) return;
    vid.muted = !vid.muted;
    setMuted(vid.muted);
  };

  const handleSeek = (next: number) => {
    const vid = videoRef.current;
    if (vid && Number.isFinite(next)) {
      vid.currentTime = next;
      setCurrentTime(next);
    }
  };

  const preview = () => {
    videoRef.current?.pause();
    openMediaLightbox({ kind: 'video', url: videoUrl, title: nodeData.label, subtitle: previewSubtitle });
  };

  return (
    <NodeFrame
      id={id}
      nodeType="video"
      data={nodeData}
      selected={selected}
      onPreview={videoUrl ? preview : undefined}
      mediaFrameless
      widthOverride={width}
    >
      {videoUrl ? (
        <div
          className="otv-media-stage otv-video-stage"
          style={{ aspectRatio: output?.width && output?.height ? `${output.width} / ${output.height}` : cssAspect }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            preview();
          }}
        >
          <video
            ref={videoRef}
            src={videoUrl}
            playsInline
            loop
            preload="metadata"
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onLoadedMetadata={(e) => {
              const d = e.currentTarget.duration;
              if (Number.isFinite(d) && d > 0) setDuration(d);
            }}
            onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
            onClick={togglePlay}
          />

          {/* LibTV-style overlaid minimal transport bar */}
          <div className="otv-video-hud nodrag" onClick={(e) => e.stopPropagation()}>
            <Button
              type="button"
              variant="plain"
              className="otv-video-hud-btn"
              onClick={togglePlay}
              aria-label={playing ? (tx('暂停', 'Pause')) : (tx('播放', 'Play'))}
            >
              {playing ? <Pause size={12} aria-hidden="true" /> : <Play size={12} aria-hidden="true" />}
            </Button>
            <span className="otv-video-hud-time">{fmtSec(currentTime)}</span>
            <Slider
              label="Seek video"
              className="otv-video-hud-scrubber"
              min={0}
              max={duration || 1}
              step={0.05}
              value={Math.min(currentTime, duration || 1)}
              onPreview={handleSeek}
              onCommit={handleSeek}
            />
            <span className="otv-video-hud-time">{fmtSec(duration)}</span>
            <Button
              type="button"
              variant="plain"
              className="otv-video-hud-btn"
              onClick={toggleMute}
              aria-label={muted ? (tx('取消静音', 'Unmute')) : (tx('静音', 'Mute'))}
            >
              {muted ? <VolumeX size={12} aria-hidden="true" /> : <Volume2 size={12} aria-hidden="true" />}
            </Button>
          </div>
        </div>
      ) : (
        <div className="otv-media-empty" style={{ aspectRatio: cssAspect }}>
          <Film size={24} strokeWidth={1.5} className="otv-subtle" />
          <div className="otv-media-empty-prompt" data-has-prompt={!!nodeData.prompt}>
            {nodeData.prompt
              ? nodeData.prompt
              : tx('连接首帧画面或描述动态运镜', 'Connect keyframe or describe camera motion')}
          </div>
        </div>
      )}
    </NodeFrame>
  );
};
