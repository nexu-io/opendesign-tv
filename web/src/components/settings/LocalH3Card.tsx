import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Cloud,
  Copy,
  Cpu,
  HardDrive,
  Loader2,
  Play,
  Plug,
  RefreshCw,
  Terminal,
} from 'lucide-react';
import { Button } from 'open-design-ui/button';
import type { LocalH3DoctorReport } from '@shared/types';
import { api } from '../../api/client';
import { useAppStore } from '../../store/useAppStore';
import { tx } from '@/i18n/runtime';

interface LocalH3LaunchLogState {
  running: boolean;
  pid?: number;
  exitCode: number | null;
  command?: string;
  logPath: string;
  startedAt?: string;
  progressPercent?: number;
  progressDetail?: string;
  lines: string[];
}

export function LocalH3Card() {
  const locale = useAppStore((s) => s.locale);
  const providers = useAppStore((s) => s.providers);
  const refreshProviders = useAppStore((s) => s.refreshProviders);
  const refreshModels = useAppStore((s) => s.refreshModels);
  const pushToast = useAppStore((s) => s.pushToast);

  const isZh = locale === 'zh-CN';

  const [report, setReport] = useState<LocalH3DoctorReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [starting, setStarting] = useState(false);
  const [launchState, setLaunchState] = useState<LocalH3LaunchLogState | null>(null);
  const [showLogs, setShowLogs] = useState(false);
  const [useCnMirror, setUseCnMirror] = useState(isZh);
  const [showCommands, setShowCommands] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const pollCountRef = useRef(0);
  const wasLaunchingRef = useRef(false);
  const logPreRef = useRef<HTMLPreElement | null>(null);

  const loadStatus = useCallback(async (refresh = false) => {
    setLoading(true);
    setError(null);
    try {
      const next = await api.getLocalH3Status(refresh);
      setReport(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  const loadLaunchLogs = useCallback(async () => {
    try {
      const next = await api.getLocalH3Logs();
      setLaunchState(next);
      if (next.running) {
        setShowLogs(true);
      }
      if (wasLaunchingRef.current && !next.running) {
        // Script just finished installing/starting — re-probe live services & refresh models immediately
        await loadStatus(true);
        await Promise.all([refreshProviders(), refreshModels()]);
      }
      wasLaunchingRef.current = next.running;
    } catch {
      // ignore transient poll failures
    }
  }, [loadStatus, refreshModels, refreshProviders]);

  useEffect(() => {
    void loadStatus(false);
    void loadLaunchLogs();
  }, [loadLaunchLogs, loadStatus]);

  useEffect(() => {
    if (showLogs && logPreRef.current) {
      logPreRef.current.scrollTop = logPreRef.current.scrollHeight;
    }
  }, [showLogs, launchState?.lines]);

  useEffect(() => {
    if (!launchState?.running) return;
    pollCountRef.current = 0;
    const timer = window.setInterval(() => {
      pollCountRef.current += 1;
      void loadLaunchLogs();
      if (pollCountRef.current % 3 === 0) {
        void loadStatus(true);
      }
    }, 2000);
    return () => window.clearInterval(timer);
  }, [launchState?.running, loadLaunchLogs, loadStatus]);

  const localProvider = providers.find((p) => p.kind === 'local-video' && p.enabled);
  const runningService = report?.services.find((s) => s.running);
  const h3cService = report?.services.find((s) => s.engine === 'h3c');
  const isRunning = Boolean(report?.activeEndpoint || runningService);
  const isLaunching = Boolean(starting || launchState?.running);
  const isReadyRunning = isRunning && !isLaunching;
  const isEngineReadyMissingWeights = Boolean(
    !isRunning && !isLaunching && h3cService?.installed && !h3cService.running,
  );
  const isLowDiskForWeights = Boolean(
    report && report.recommendedEngine === 'h3c' && report.hardware.freeDiskGb < 140,
  );
  const launchFailed = Boolean(
    !isLaunching && !isRunning && launchState?.exitCode !== null && launchState?.exitCode !== undefined && launchState.exitCode !== 0,
  );
  const activeEngine = report?.activeEngine ?? runningService?.engine;
  const activeEndpoint = report?.activeEndpoint ?? runningService?.endpoint;

  const handleConnect = async () => {
    if (!activeEndpoint && !activeEngine) return;
    setConnecting(true);
    try {
      const res = await api.connectLocalH3({
        baseUrl: activeEndpoint,
        engine: activeEngine,
      });
      setReport(res.report);
      await Promise.all([refreshProviders(), refreshModels()]);
      pushToast(
        tx('已接入本地 MiniMax H3 ({0})', 'Connected local MiniMax H3 ({0})', [activeEngine ?? 'local']),
        'success',
      );
    } catch (err) {
      pushToast(
        err instanceof Error ? err.message : tx('接入本地服务失败', 'Failed to connect local service'),
        'error',
      );
    } finally {
      setConnecting(false);
    }
  };

  const handleStartScript = async () => {
    setStarting(true);
    try {
      const engineParam =
        report?.recommendedEngine === 'comfyui' ||
        report?.recommendedEngine === 'freevideo' ||
        report?.recommendedEngine === 'h3c'
          ? report.recommendedEngine
          : 'auto';
      const res = await api.startLocalH3({
        mirror: useCnMirror ? 'cn' : 'default',
        engine: engineParam,
      });
      setShowLogs(true);
      wasLaunchingRef.current = true;
      await loadLaunchLogs();
      pushToast(
        res.alreadyRunning
          ? tx('本地 MiniMax H3 正在后台下载/启动中，下方可实时查看进度', 'Local MiniMax H3 is already installing/starting in background.')
          : tx('已开始后台安装/启动本地 MiniMax H3，下方将实时刷新进度与日志', 'Started local MiniMax H3 in background; live progress is shown below.'),
        'info',
      );
    } catch (err) {
      pushToast(
        err instanceof Error ? err.message : tx('启动脚本失败', 'Failed to launch start script'),
        'error',
      );
    } finally {
      setStarting(false);
    }
  };

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1600);
    } catch {
      pushToast(tx('复制失败，请手动选中命令', 'Copy failed; please copy manually'), 'warning');
    }
  };

  const formatGpuBadge = (r: LocalH3DoctorReport): string => {
    const hw = r.hardware;
    if (hw.gpuVendor === 'nvidia') {
      const vram = hw.vramGb !== undefined ? ` · ${hw.vramGb} GB VRAM` : '';
      const cap = hw.computeCapability ? ` (SM ${hw.computeCapability})` : '';
      return `${hw.gpuName || 'NVIDIA GPU'}${vram}${cap}`;
    }
    if (hw.appleSilicon) {
      return `${hw.gpuName || 'Apple Silicon'} · ${hw.totalRamGb} GB Unified RAM`;
    }
    return `${hw.cpuModel || hw.arch} · ${hw.totalRamGb} GB RAM`;
  };

  const setupCmd = report
    ? useCnMirror
      ? report.cnSetupCommand
      : report.setupCommand
    : '';

  return (
    <div
      className="otv-card otv-card-pad"
      style={{ background: 'var(--otv-surface-2)', gap: 'var(--od-space-12)' }}
      data-testid="local-h3-card"
    >
      {/* Header Row */}
      <div className="otv-form-row" style={{ flexWrap: 'wrap', gap: 'var(--od-space-10)', alignItems: 'flex-start' }}>
        <div style={{ flex: '1 1 280px', minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-8)', flexWrap: 'wrap' }}>
            <Cpu size={15} className="otv-accent-text" />
            <strong style={{ fontSize: 'var(--od-text-base)' }}>
              {tx('本地免费部署 MiniMax H3', 'Local MiniMax H3 (Free)')}
            </strong>
            {report && (
              <span
                className={`otv-badge ${
                  isLaunching
                    ? 'otv-badge-warning'
                    : isReadyRunning
                      ? 'otv-badge-success'
                      : isEngineReadyMissingWeights
                        ? 'otv-badge-warning'
                        : launchFailed
                          ? 'otv-badge-danger'
                          : report.canRunLocally
                            ? 'otv-badge-cyan'
                            : 'otv-badge-gold'
                }`}
              >
                {isLaunching
                  ? tx('安装 / 启动中{0}', 'Installing / Starting{0}', [launchState?.progressPercent !== undefined ? ` · ${launchState.progressPercent}%` : '...'])
                  : isReadyRunning
                    ? tx('运行中 · {0}', 'Running · {0}', [activeEngine])
                    : launchFailed
                      ? tx('启动异常 (code {0})', 'Launch failed ({0})', [launchState?.exitCode])
                      : isEngineReadyMissingWeights
                        ? isLowDiskForWeights
                          ? tx('引擎已编译 · 磁盘不足（缺 135 GB 权重）', 'Engine Ready · Low Disk (135 GB Weights Missing)')
                          : tx('引擎已编译 · 缺模型权重', 'Engine Ready · Weights Missing')
                        : report.canRunLocally
                          ? tx('硬件达标 · 未启动', 'Ready · Stopped')
                          : tx('推荐使用云端', 'Cloud Recommended')}
              </span>
            )}
            {localProvider && isReadyRunning && (
              <span className="otv-badge otv-badge-success">
                {tx('已接入 OpenTV', 'Connected')}
              </span>
            )}
          </div>
          <div className="otv-muted" style={{ fontSize: 'var(--od-text-sm)', marginTop: 'var(--od-space-3)', overflowWrap: 'anywhere' }}>
            {loading && !report
              ? tx('正在检测本机显卡、内存与本地推理服务...', 'Probing local GPU, memory, and inference services...')
              : error
                ? error
                : isReadyRunning && localProvider
                  ? tx('本地 MiniMax H3 推理引擎与完整权重已就绪并接入 OpenTV，可直接回画布免费生成视频。', 'Local MiniMax H3 engine and full weights are ready and connected to OpenTV — generate locally at $0.')
                  : report?.summary}
          </div>
        </div>

        {/* Action Buttons */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-8)', flexWrap: 'wrap' }}>
          <Button
            type="button"
            variant="secondary"
            size="md"
            disabled={loading}
            icon={<RefreshCw size={13} aria-hidden="true" />}
            onClick={() => {
              void loadStatus(true);
              void loadLaunchLogs();
            }}
            data-testid="local-h3-rescan-btn"
          >
            <span>{tx('重新检测', 'Re-scan')}</span>
          </Button>

          {report && isReadyRunning && (
            <Button
              type="button"
              variant={localProvider ? 'secondary' : 'primary'}
              size="md"
              disabled={connecting}
              icon={
                localProvider ? (
                  <Check size={13} aria-hidden="true" />
                ) : (
                  <Plug size={13} aria-hidden="true" />
                )
              }
              onClick={() => void handleConnect()}
              data-testid="local-h3-connect-btn"
            >
              <span>
                {connecting
                  ? tx('同步中...', 'Syncing...')
                  : localProvider
                    ? tx('已就绪 · 刷新模型', 'Ready · Refresh')
                    : tx('一键接入本地服务', 'Connect Local Service')}
              </span>
            </Button>
          )}

          {report && report.canRunLocally && !isReadyRunning && (
            <Button
              type="button"
              variant="primary"
              size="md"
              disabled={isLaunching}
              icon={
                isLaunching ? (
                  <Loader2 size={13} className="otv-spin" aria-hidden="true" />
                ) : (
                  <Play size={13} aria-hidden="true" />
                )
              }
              onClick={() => void handleStartScript()}
              data-testid="local-h3-start-btn"
            >
              <span>
                {isLaunching
                  ? tx('后台安装 / 启动中{0}', 'Starting{0}', [launchState?.progressPercent !== undefined ? ` (${launchState.progressPercent}%)` : '...'])
                  : launchFailed
                    ? tx('重试一键启动', 'Retry Launch')
                    : isEngineReadyMissingWeights && !isLowDiskForWeights
                      ? tx('下载权重并启用', 'Download Weights')
                      : tx('一键启动脚本', 'Launch Local H3')}
              </span>
            </Button>
          )}
        </div>
      </div>

      {/* Hardware & Runtime Badges */}
      {report && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-8)', flexWrap: 'wrap' }}>
          <span className="otv-badge">
            <Cpu size={11} />
            <span>{formatGpuBadge(report)}</span>
          </span>
          <span className="otv-badge">
            <HardDrive size={11} />
            <span>
              {tx('可用磁盘 {0} GB', 'Free SSD {0} GB', [report.hardware.freeDiskGb])}
            </span>
          </span>
          {activeEndpoint && (
            <span className="otv-badge otv-badge-cyan" style={{ fontFamily: 'var(--otv-font-mono)' }}>
              {activeEndpoint}
            </span>
          )}
        </div>
      )}

      {/* h3.c engine ready but MiniMax-H3 weights missing (especially when disk < 140 GB) */}
      {report && isEngineReadyMissingWeights && (
        <div
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: 'var(--od-space-8)',
            padding: 'var(--od-space-10) var(--od-space-12)',
            borderRadius: 'var(--otv-radius-sm)',
            background: 'var(--otv-inset)',
            border: '1px solid var(--otv-border-subtle)',
            fontSize: 'var(--od-text-sm)',
            lineHeight: 1.5,
          }}
        >
          <AlertTriangle
            size={15}
            style={{ marginTop: 'var(--od-space-2)', flexShrink: 0, color: 'var(--otv-warning)' }}
            aria-hidden="true"
          />
          <div className="otv-muted" style={{ overflowWrap: 'anywhere' }}>
            {isLowDiskForWeights ? (
              isZh ? (
                <>
                  <strong>为什么还不是「运行中」？</strong> <code>h3.c</code> 原生 Metal 推理引擎已编译完成并接入 OpenTV，但{' '}
                  <code>MiniMax-H3 FL2VA</code> 完整权重约需 <strong>135 GB</strong> 硬盘（当前剩余{' '}
                  <strong>{report.hardware.freeDiskGb} GB</strong>），脚本已自动跳过下载以免撑爆磁盘。
                  <br />
                  可选方案：① 清理出约 <strong>140 GB</strong> 空间后再点「一键启动脚本」；② 插外接硬盘执行{' '}
                  <code>bash scripts/local-h3/setup-h3.sh --engine h3c --offline-dir /Volumes/&lt;SSD&gt;/MiniMax-H3</code>
                  ；③ 直接使用云端 <code>minimax/h3-developer</code>（$0.015/s）。
                </>
              ) : (
                <>
                  <strong>Why not Running yet?</strong> Native Metal <code>h3.c</code> is compiled and registered, but{' '}
                  <code>MiniMax-H3 FL2VA</code> weights require <strong>~135 GB</strong> free disk (currently{' '}
                  <strong>{report.hardware.freeDiskGb} GB</strong>), so auto-download was skipped safely.
                  <br />
                  Free ~<strong>140 GB</strong> and re-run, point an external SSD via{' '}
                  <code>--offline-dir /Volumes/&lt;SSD&gt;/MiniMax-H3</code>, or use cloud{' '}
                  <code>minimax/h3-developer</code> ($0.015/s).
                </>
              )
            ) : isZh ? (
              <>
                <code>h3.c</code> 原生 Metal 推理引擎已编译就绪，尚缺 <code>MiniMax-H3</code> 模型权重（约 135 GB）。点击上方「下载权重并启用」即可自动断点续传下载。
              </>
            ) : (
              <>
                Native Metal <code>h3.c</code> binary is compiled and ready; waiting for <code>MiniMax-H3</code> weights (~135 GB). Click Download Weights above to fetch with resume support.
              </>
            )}
          </div>
        </div>
      )}

      {/* Hardware insufficient friendly inline fallback note (no modal / no nag) */}
      {report && !report.canRunLocally && (
        <div
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: 'var(--od-space-8)',
            padding: 'var(--od-space-10) var(--od-space-12)',
            borderRadius: 'var(--otv-radius-sm)',
            background: 'var(--otv-inset)',
            fontSize: 'var(--od-text-sm)',
          }}
        >
          <Cloud size={15} style={{ marginTop: 'var(--od-space-2)', flexShrink: 0 }} className="otv-accent-text" />
          <div className="otv-muted">
            {isZh ? (
              <>
                本机暂未达到本地运行门槛（建议 <strong>NVIDIA &gt;= 8GB 显存 Compute 8.0+</strong> 或{' '}
                <strong>Apple Silicon &gt;= 24GB 统一内存</strong>）。你可以直接使用云端{' '}
                <code>minimax/h3-developer</code>（约 <strong>$0.015/s</strong>），无需本地部署。
              </>
            ) : (
              <>
                This machine is below the recommended local threshold (<strong>NVIDIA &gt;= 8GB VRAM SM 8.0+</strong>{' '}
                or <strong>Apple Silicon &gt;= 24GB unified RAM</strong>). You can seamlessly use cloud{' '}
                <code>minimax/h3-developer</code> (<strong>$0.015/s</strong>) with zero local setup.
              </>
            )}
          </div>
        </div>
      )}

      {/* Live background launch progress & terminal tail */}
      {launchState && (launchState.running || launchState.lines.length > 0) && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 'var(--od-space-6)',
            padding: 'var(--od-space-10) var(--od-space-12)',
            borderRadius: 'var(--otv-radius-sm)',
            background: 'var(--otv-inset)',
            fontSize: 'var(--od-text-xs)',
          }}
        >
          <div className="otv-form-row" style={{ gap: 'var(--od-space-8)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-6)', minWidth: 0 }}>
              {launchState.running ? (
                <Loader2 size={12} className="otv-spin otv-accent-text" />
              ) : (
                <Terminal size={12} className="otv-subtle" />
              )}
              <span style={{ fontWeight: 600 }}>
                {launchState.running
                  ? tx('后台正在安装 / 启动本地 H3{1}', 'Installing / starting local H3 in background{0}', [launchState.progressPercent !== undefined ? ` (${launchState.progressPercent}%)` : '...', launchState.progressPercent !== undefined ? `（${launchState.progressPercent}%）` : '…'])
                  : tx('最近一次后台启动日志', 'Latest background launch log')}
              </span>
              {launchState.running && launchState.progressDetail && (
                <span className="otv-subtle" style={{ fontFamily: 'var(--otv-font-mono)', fontSize: 'var(--od-text-xs)' }}>
                  {launchState.progressDetail}
                </span>
              )}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setShowLogs((v) => !v)}
            >
              <span>{showLogs ? (tx('收起日志', 'Hide log')) : tx('展开日志', 'Show log')}</span>
              {showLogs ? <ChevronUp size={12} aria-hidden="true" /> : <ChevronDown size={12} aria-hidden="true" />}
            </Button>
          </div>
          {launchState.running && launchState.progressPercent !== undefined && (
            <div
              style={{
                height: 4,
                borderRadius: 'var(--r5)',
                background: 'var(--otv-border-subtle)',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  width: `${launchState.progressPercent}%`,
                  height: '100%',
                  background: 'var(--otv-accent)',
                  transition: 'width 300ms ease',
                }}
              />
            </div>
          )}
          {showLogs && launchState.lines.length > 0 && (
            <pre
              ref={logPreRef}
              className="otv-code-block"
              style={{
                margin: 0,
                maxHeight: 160,
                overflowY: 'auto',
                fontSize: 'var(--od-text-xs)',
                lineHeight: 1.45,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-all',
              }}
            >
              {launchState.lines.slice(-12).join('\n')}
            </pre>
          )}
        </div>
      )}

      {/* Collapsible inline setup & start commands */}
      {report && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-8)' }}>
          <div className="otv-form-row" style={{ flexWrap: 'wrap', gap: 'var(--od-space-8)' }}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              icon={<Terminal size={12} aria-hidden="true" />}
              onClick={() => setShowCommands((v) => !v)}
              data-testid="local-h3-toggle-cmds"
            >
              <span>
                {tx('安装与启动命令', 'Setup & Start Commands')}
              </span>
              {showCommands ? <ChevronUp size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
            </Button>

            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 'var(--od-space-6)',
                fontSize: 'var(--od-text-xs)',
                cursor: 'pointer',
              }}
              className="otv-muted"
            >
              <input
                type="checkbox"
                checked={useCnMirror}
                onChange={(e) => setUseCnMirror(e.target.checked)}
                data-testid="local-h3-cn-mirror-toggle"
              />
              <span>{tx('国内镜像 (--mirror cn)', 'China Mirror (--mirror cn)')}</span>
            </label>
          </div>

          {showCommands && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-8)' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-4)' }}>
                <div className="otv-form-row">
                  <span className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>
                    {tx('1. 首次一键安装（自动写入 OpenTV 配置）', '1. One-time setup (auto-registers in OpenTV)')}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    icon={copiedKey === 'setup' ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                    onClick={() => void handleCopy('setup', setupCmd)}
                  >
                    <span>{copiedKey === 'setup' ? (tx('已复制', 'Copied')) : tx('复制', 'Copy')}</span>
                  </Button>
                </div>
                <pre className="otv-code-block">{setupCmd}</pre>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-4)' }}>
                <div className="otv-form-row">
                  <span className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>
                    {tx('2. 日常一键启动', '2. Daily start')}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    icon={copiedKey === 'start' ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                    onClick={() => void handleCopy('start', report.startCommand)}
                  >
                    <span>{copiedKey === 'start' ? (tx('已复制', 'Copied')) : tx('复制', 'Copy')}</span>
                  </Button>
                </div>
                <pre className="otv-code-block">{report.startCommand}</pre>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
