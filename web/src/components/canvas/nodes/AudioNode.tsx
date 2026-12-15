import React, { useRef, useState } from 'react';
import type { NodeProps } from '@xyflow/react';
import { Pause, Play, Volume2 } from 'lucide-react';
import { Button } from 'open-design-ui/button';
import { Slider } from 'open-design-ui/slider';
import type { CanvasNodeData } from '@shared/types';
import { api } from '@/api/client';
import { useAppStore } from '@/store/useAppStore';
import { NodeFrame } from './NodeFrame';
import { tx } from '@/i18n/runtime';

const WAVE_BARS = [9, 17, 13, 22, 16, 25, 14, 19, 11, 21, 15, 18, 10, 16, 12, 20];

function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

export const AudioNode: React.FC<NodeProps> = ({ id, data, selected }) => {
  const nodeData = data as CanvasNodeData;
  const locale = useAppStore((s) => s.locale);
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const isZh = locale === 'zh-CN';

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);

  const output = nodeData.outputAssets?.[0];
  const audioUrl = output
    ? api.getAssetFileUrl(activeProjectId, output)
    : '';

  const modeLabel =
    nodeData.mode === 'text-to-music'
      ? 'BGM'
      : nodeData.mode === 'text-to-sfx'
        ? 'SFX'
        : 'TTS';
  const eyebrowRight = [modeLabel, nodeData.voiceId || nodeData.speakerVoice].filter(Boolean).join(' · ');

  const progressRatio = duration > 0 ? Math.min(1, currentTime / duration) : 0;

  const togglePlay = (e: React.MouseEvent) => {
    e.stopPropagation();
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) void el.play().catch(() => {});
    else el.pause();
  };

  return (
    <NodeFrame
      id={id}
      nodeType="audio"
      data={nodeData}
      selected={selected}
      widthOverride={292}
      eyebrowRight={eyebrowRight}
    >
      {audioUrl ? (
        <div className="otv-audio-player nodrag">
          <audio
            ref={audioRef}
            src={audioUrl}
            preload="metadata"
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => setPlaying(false)}
            onLoadedMetadata={(e) => {
              const d = e.currentTarget.duration;
              if (Number.isFinite(d) && d > 0) setDuration(d);
            }}
            onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
          />
          <Button
            type="button"
            variant="plain"
            className="otv-audio-play-btn"
            onClick={togglePlay}
            aria-label={playing ? (tx('暂停音频', 'Pause audio')) : (tx('播放音频', 'Play audio'))}
          >
            {playing ? <Pause size={13} aria-hidden="true" /> : <Play size={13} aria-hidden="true" />}
          </Button>

          <div className="otv-audio-wave-wrap">
            <div className="otv-audio-wave-bars">
              {WAVE_BARS.map((h, idx) => {
                const active = idx / WAVE_BARS.length <= progressRatio;
                return (
                  <span
                    key={idx}
                    className={`otv-audio-bar ${active ? 'active' : ''}`}
                    style={{ height: h }}
                  />
                );
              })}
            </div>
            <Slider
              label="Seek audio"
              className="otv-audio-scrubber"
              min={0}
              max={duration || 1}
              step={0.05}
              value={Math.min(currentTime, duration || 1)}
              onPreview={(next) => {
                if (audioRef.current && Number.isFinite(next)) {
                  audioRef.current.currentTime = next;
                  setCurrentTime(next);
                }
              }}
              onCommit={(next) => {
                if (audioRef.current && Number.isFinite(next)) {
                  audioRef.current.currentTime = next;
                  setCurrentTime(next);
                }
              }}
            />
          </div>

          <span className="otv-audio-time">{fmtTime(playing ? currentTime : duration)}</span>
        </div>
      ) : (
        <div className="otv-audio-empty">
          <div className="otv-audio-wave-bars" style={{ height: 22 }}>
            {WAVE_BARS.slice(0, 10).map((h, idx) => (
              <span key={idx} className="otv-audio-bar" style={{ height: Math.round(h * 0.72) }} />
            ))}
            <Volume2 size={13} className="otv-subtle" style={{ marginLeft: 'var(--od-space-4)' }} />
          </div>
          <div className="otv-audio-dialogue">
            {nodeData.dialogueText || nodeData.prompt || (tx('选中后在下方输入台词或音效描述…', 'Enter dialogue or SFX prompt below…'))}
          </div>
        </div>
      )}
    </NodeFrame>
  );
};
