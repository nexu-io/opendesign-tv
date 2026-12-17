import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import RiCheckLine from 'open-design-ui/icons/check-line';
import RiFileCopyLine from 'open-design-ui/icons/file-copy-line';
import RiRefreshLine from 'open-design-ui/icons/refresh-line';
import RiTerminalLine from 'open-design-ui/icons/terminal-line';
import RiWrenchLine from 'open-design-ui/icons/wrench-line';
import { Button } from 'open-design-ui/button';
import { Tabs, TabsIndicator, TabsList, TabsTrigger } from 'open-design-ui/tabs';
import { api, type CliShimStatusResponse } from '../../api/client';
import { useAppStore } from '../../store/useAppStore';
import { useI18n } from '../../store/useI18n';
import { formatUserError } from '../../utils/errorDisplay';
import { useScopedTimeout } from '../common/useScopedTimeout';

type CommandGroupId = 'oneliner' | 'workflow' | 'readiness';
type ShellKind = 'zsh' | 'bash';

interface CliCommandTemplate {
  id: string;
  labelZh: string;
  labelEn: string;
  argsZh: string;
  argsEn: string;
}

const COMMAND_GROUPS: Record<CommandGroupId, CliCommandTemplate[]> = {
  oneliner: [
    {
      id: 'cmd-image',
      labelZh: '生图',
      labelEn: 'Image',
      argsZh: 'image "赛博长安雨夜霓虹小巷，35mm电影感" --aspect 9:16 --open',
      argsEn: 'image "Neon-lit rainy alley in cyber Chang\'an, 35mm cinematic" --aspect 9:16 --open',
    },
    {
      id: 'cmd-video',
      labelZh: '图生视频',
      labelEn: 'Image to Video',
      argsZh: 'video "镜头缓缓推进，主角回头看镜头" --image ./frame.png --duration 5 --open',
      argsEn: 'video "Slow push-in as the protagonist turns toward camera" --image ./frame.png --duration 5 --open',
    },
    {
      id: 'cmd-audio',
      labelZh: '配音',
      labelEn: 'Voiceover',
      argsZh: 'audio "你以为这就结束了吗？" --kind voiceover --out ./vo1.mp3',
      argsEn: 'audio "You thought this was the end?" --kind voiceover --out ./vo1.mp3',
    },
  ],
  workflow: [
    {
      id: 'cmd-project',
      labelZh: '新建并绑定项目',
      labelEn: 'Create & bind project',
      argsZh: 'project create "赛博短剧第1集" --kind short-drama --aspect 9:16 --use',
      argsEn: 'project create "Short Drama Ep1" --kind short-drama --aspect 9:16 --use',
    },
    {
      id: 'cmd-template',
      labelZh: '查看模板',
      labelEn: 'List templates',
      argsZh: 'template list --category short-drama',
      argsEn: 'template list --category short-drama',
    },
    {
      id: 'cmd-open',
      labelZh: '打开画布',
      labelEn: 'Open Studio',
      argsZh: 'open',
      argsEn: 'open',
    },
  ],
  readiness: [
    {
      id: 'cmd-status',
      labelZh: '版本与登录状态',
      labelEn: 'Version & account',
      argsZh: 'status',
      argsEn: 'status',
    },
    {
      id: 'cmd-doctor',
      labelZh: '环境自检',
      labelEn: 'Diagnostics',
      argsZh: 'doctor',
      argsEn: 'doctor',
    },
    {
      id: 'cmd-login',
      labelZh: '浏览器登录',
      labelEn: 'Sign in',
      argsZh: 'login --wait',
      argsEn: 'login --wait',
    },
  ],
};

const CLI_SKILL_PROMPT = {
  zh: '使用 OpenDesign TV 的 opentv-cli 技能，通过 opentv CLI 检查我的本机环境状态，并直接把下面的创意生成到可编辑画布中：',
  en: 'Use the OpenDesign TV opentv-cli skill to check my local opentv CLI readiness and generate the following idea directly onto an editable canvas:',
};

function formatCliBinary(status: CliShimStatusResponse | null): { bin: string; usingFullPath: boolean } {
  if (status && status.installed && !status.inPath && status.shimPath) {
    const raw = status.shimPath;
    const bin = /\s/.test(raw) ? `"${raw}"` : raw;
    return { bin, usingFullPath: true };
  }
  return { bin: 'opentv', usingFullPath: false };
}

function buildPersistentPathCommand(status: CliShimStatusResponse, shell: ShellKind): string {
  if (status.platform === 'win32') {
    return status.pathExportCommand;
  }
  const rcFile = shell === 'bash' ? '~/.bashrc' : '~/.zshrc';
  return `echo '${status.pathExportCommand}' >> ${rcFile} && source ${rcFile}`;
}

export function PluginsCliPanel() {
  const t = useI18n();
  const locale = useAppStore((s) => s.locale);
  const isZh = locale === 'zh-CN';
  const pushToast = useAppStore((s) => s.pushToast);

  const schedule = useScopedTimeout();
  const [status, setStatus] = useState<CliShimStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [installing, setInstalling] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [shellKind, setShellKind] = useState<ShellKind>('zsh');
  const [commandGroup, setCommandGroup] = useState<CommandGroupId>('oneliner');

  const copyText = async (id: string, text: string) => {
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {
      copied = false;
    }

    if (!copied && typeof document !== 'undefined') {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.setAttribute('readonly', 'true');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        textarea.style.pointerEvents = 'none';
        document.body.appendChild(textarea);
        textarea.select();
        copied = document.execCommand('copy');
        document.body.removeChild(textarea);
      } catch {
        copied = false;
      }
    }

    if (copied) {
      setCopiedId(id);
      schedule(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
    } else {
      pushToast(
        isZh ? '自动复制失败，请手动复制' : 'Clipboard unavailable — please copy manually',
        'error',
      );
    }
  };

  const fetchStatus = useCallback(async (showSpinner = true) => {
    if (showSpinner) setLoading(true);
    try {
      const res = await api.getCliStatus();
      setStatus(res);
      setUnavailable(false);
    } catch {
      setStatus(null);
      setUnavailable(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchStatus(true);
  }, [fetchStatus]);

  const handleInstallCli = async () => {
    if (installing) return;
    setInstalling(true);
    try {
      const res = await api.installCliShim();
      setStatus(res);
      setUnavailable(false);
      pushToast(
        res.inPath
          ? isZh
            ? 'opentv CLI 已安装并就绪'
            : 'opentv CLI installed and ready'
          : isZh
            ? 'opentv CLI 已安装到本地，按提示加入 PATH 或直接使用下方完整路径命令'
            : 'opentv CLI installed — add to PATH or run the full-path commands below',
        'success',
      );
    } catch (err) {
      pushToast(formatUserError(err, locale), 'error');
    } finally {
      setInstalling(false);
    }
  };

  const { bin, usingFullPath } = useMemo(() => formatCliBinary(status), [status]);
  const activeCommands = COMMAND_GROUPS[commandGroup];
  const skillPrompt = isZh ? CLI_SKILL_PROMPT.zh : CLI_SKILL_PROMPT.en;
  const persistentPathCmd = status ? buildPersistentPathCommand(status, shellKind) : '';

  const statusBadge = (() => {
    if (loading) {
      return <span className="otv-badge">{isZh ? '检测中...' : 'Checking...'}</span>;
    }
    if (unavailable || !status) {
      return (
        <span className="otv-badge">
          {isZh ? '仅桌面端 / 本地服务可用' : 'Desktop / Local Only'}
        </span>
      );
    }
    if (status.installed && status.inPath) {
      return (
        <span className="otv-badge otv-badge-success">
          {isZh ? '已就绪' : 'Ready'}
        </span>
      );
    }
    if (status.installed) {
      return (
        <span className="otv-badge otv-badge-warning">
          {isZh ? '待加入 PATH' : 'Add to PATH'}
        </span>
      );
    }
    return <span className="otv-badge">{isZh ? '未安装' : 'Not Installed'}</span>;
  })();

  const installButtonVariant = !status?.installed
    ? 'primary'
    : status.inPath
      ? 'ghost'
      : 'secondary';

  return (
    <div className="otv-cli-panel" data-testid="plugins-cli-panel">
      {/* Step 1: Setup & Readiness */}
      <section className="otv-plugins-section">
        <div className="otv-card otv-cli-hero-card">
          <div className="otv-cli-hero-top">
            <div className="otv-plugins-ext-main">
              <span className="otv-cli-step-badge" aria-hidden="true">1</span>
              <div className="otv-plugins-ext-body">
                <div className="otv-plugins-ext-title-row">
                  <strong className="otv-plugins-ext-title">
                    {isZh ? '环境就绪' : 'Environment'}
                  </strong>
                  {statusBadge}
                  {status?.appVersion && (
                    <span className="otv-plugins-skill-slug">v{status.appVersion}</span>
                  )}
                </div>
              </div>
            </div>

            {!unavailable && (
              <div className="otv-plugins-ext-actions">
                <Button
                  type="button"
                  variant={installButtonVariant}
                  size="sm"
                  loading={installing}
                  icon={installing ? undefined : <RiWrenchLine size={14} aria-hidden="true" />}
                  title={
                    status?.installed
                      ? isZh
                        ? '仅刷新本地 ~/.opentv/bin/opentv 启动入口脚本，不会重新下载'
                        : 'Refreshes the local ~/.opentv/bin/opentv launcher script only — does not re-download'
                      : undefined
                  }
                  onClick={() => void handleInstallCli()}
                  data-testid="cli-install-shim-btn"
                >
                  <span>
                    {status?.installed
                      ? isZh
                        ? '修复命令入口'
                        : 'Repair CLI'
                      : isZh
                        ? '配置 CLI 命令'
                        : 'Set Up CLI'}
                  </span>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={loading || installing}
                  icon={<RiRefreshLine size={14} aria-hidden="true" />}
                  aria-label={isZh ? '重新检测状态' : 'Re-check status'}
                  title={isZh ? '重新检测状态' : 'Re-check status'}
                  onClick={() => void fetchStatus(true)}
                  data-testid="cli-refresh-status-btn"
                />
              </div>
            )}
          </div>

          {status && status.installed && !status.inPath && (
            <div className="otv-cli-meta-strip">
              <div className="otv-cli-path-box" data-testid="cli-path-hint">
                <div className="otv-cli-path-head">
                  <span className="otv-cli-path-text">
                    {isZh
                      ? '加入 PATH 后可直接使用 opentv：'
                      : 'Add to PATH to run `opentv` anywhere:'}
                  </span>
                  {status.platform !== 'win32' && (
                    <Tabs
                      variant="pill"
                      size="sm"
                      value={shellKind}
                      onValueChange={(value) => setShellKind(value as ShellKind)}
                    >
                      <TabsList aria-label={isZh ? '选择 Shell 类型' : 'Shell profile'}>
                        <TabsIndicator />
                        <TabsTrigger value="zsh">zsh</TabsTrigger>
                        <TabsTrigger value="bash">bash</TabsTrigger>
                      </TabsList>
                    </Tabs>
                  )}
                </div>
                <div className="otv-cli-cmd-row">
                  <code className="otv-cli-cmd-code">{persistentPathCmd}</code>
                  <Button
                    type="button"
                    variant="primary"
                    size="xs"
                    icon={
                      copiedId === 'path-export' ? (
                        <RiCheckLine size={12} aria-hidden="true" />
                      ) : (
                        <RiFileCopyLine size={12} aria-hidden="true" />
                      )
                    }
                    onClick={() => void copyText('path-export', persistentPathCmd)}
                  >
                    <span>{copiedId === 'path-export' ? t.app.copied : isZh ? '复制' : 'Copy'}</span>
                  </Button>
                </div>
              </div>
            </div>
          )}

          {status && status.installed && status.inPath && (
            <div className="otv-cli-meta-strip">
              <div className="otv-cli-cmd-row">
                <code className="otv-cli-cmd-code">opentv status</code>
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  icon={
                    copiedId === 'verify-status' ? (
                      <RiCheckLine size={12} aria-hidden="true" />
                    ) : (
                      <RiFileCopyLine size={12} aria-hidden="true" />
                    )
                  }
                  onClick={() => void copyText('verify-status', 'opentv status')}
                >
                  <span>
                    {copiedId === 'verify-status'
                      ? t.app.copied
                      : isZh
                        ? '复制验证命令'
                        : 'Copy Verify'}
                  </span>
                </Button>
              </div>
            </div>
          )}

          {unavailable && (
            <div className="otv-cli-meta-strip">
              <div className="otv-cli-path-text">
                {isZh
                  ? '安装并启动 OpenDesign TV 桌面端后会自动配置 ~/.opentv/bin/opentv；源码开发模式可运行 npm run cli -- install-shim。'
                  : 'Install and launch OpenDesign TV Desktop to set up ~/.opentv/bin/opentv automatically, or run `npm run cli -- install-shim` from a source checkout.'}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Step 2: Run Your First Command */}
      <section className="otv-plugins-section">
        <div className="otv-card otv-cli-group-card">
          <div className="otv-cli-step-head">
            <div className="otv-cli-step-title-wrap">
              <span className="otv-cli-step-badge" aria-hidden="true">2</span>
              <div className="otv-cli-group-head">
                <div className="otv-plugins-ext-title-row">
                  <strong className="otv-plugins-ext-title">
                    {isZh ? '快速试跑' : 'Quickstart'}
                  </strong>
                  {usingFullPath && (
                    <span className="otv-badge" data-testid="cli-fullpath-badge">
                      {isZh ? '已自动使用完整路径' : 'Using full path'}
                    </span>
                  )}
                </div>
                <div className="otv-plugins-skill-desc">
                  {isZh
                    ? '终端执行后，结果会自动落入当前画布。'
                    : 'Outputs land live on your current canvas.'}
                </div>
              </div>
            </div>

            <Tabs
              variant="pill"
              size="sm"
              value={commandGroup}
              onValueChange={(value) => setCommandGroup(value as CommandGroupId)}
            >
              <TabsList aria-label={isZh ? '命令场景切换' : 'Command categories'}>
                <TabsIndicator />
                <TabsTrigger value="oneliner" data-testid="cli-cmd-tab-oneliner">
                  {isZh ? '一行生成' : 'One-Liner'}
                </TabsTrigger>
                <TabsTrigger value="workflow" data-testid="cli-cmd-tab-workflow">
                  {isZh ? '项目与模板' : 'Projects'}
                </TabsTrigger>
                <TabsTrigger value="readiness" data-testid="cli-cmd-tab-readiness">
                  {isZh ? '环境与登录' : 'Diagnostics'}
                </TabsTrigger>
              </TabsList>
            </Tabs>
          </div>

          <div className="otv-cli-cmd-list">
            {activeCommands.map((item) => {
              const fullCmd = `${bin} ${isZh ? item.argsZh : item.argsEn}`;
              return (
                <div key={item.id} className="otv-cli-cmd-item">
                  <div className="otv-cli-cmd-label">
                    {isZh ? item.labelZh : item.labelEn}
                  </div>
                  <div className="otv-cli-cmd-row">
                    <code className="otv-cli-cmd-code">{fullCmd}</code>
                    <Button
                      type="button"
                      variant="secondary"
                      size="xs"
                      icon={
                        copiedId === item.id ? (
                          <RiCheckLine size={12} aria-hidden="true" />
                        ) : (
                          <RiFileCopyLine size={12} aria-hidden="true" />
                        )
                      }
                      onClick={() => void copyText(item.id, fullCmd)}
                    >
                      <span>
                        {copiedId === item.id ? t.app.copied : isZh ? '复制' : 'Copy'}
                      </span>
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="otv-cli-footnote">
            {isZh
              ? '提示：加 --dry-run 可零消耗预览参数；默认输出 JSON，加 --human 切换精简终端文本。'
              : 'Tip: pass --dry-run to preview parameters with zero spend; outputs JSON by default, or add --human for concise text.'}
          </div>
        </div>
      </section>

      {/* Step 3: Hand Off to Coding Agents */}
      <section className="otv-plugins-section">
        <div className="otv-card otv-cli-hero-card">
          <div className="otv-cli-hero-top">
            <div className="otv-plugins-ext-main">
              <span className="otv-cli-step-badge" aria-hidden="true">3</span>
              <div className="otv-plugins-ext-body">
                <div className="otv-plugins-ext-title-row">
                  <strong className="otv-plugins-ext-title">
                    {isZh ? '交给编码 Agent 自动操控' : 'Hand Off to Coding Agents'}
                  </strong>
                  <span className="otv-plugins-skill-slug">opentv-cli</span>
                </div>
                <div className="otv-plugins-ext-desc">
                  {isZh
                    ? '支持 Claude Code / Codex / Cursor / DeepSeek Harness，免配 MCP，复制发给 Agent 即可。'
                    : 'Works with Claude Code / Codex / Cursor / DeepSeek Harness — zero MCP config, just paste to your agent.'}
                </div>
              </div>
            </div>

            <div className="otv-plugins-ext-actions">
              <Button
                type="button"
                variant="primary"
                size="sm"
                icon={
                  copiedId === 'cli-skill-prompt' ? (
                    <RiCheckLine size={14} aria-hidden="true" />
                  ) : (
                    <RiFileCopyLine size={14} aria-hidden="true" />
                  )
                }
                onClick={() => void copyText('cli-skill-prompt', skillPrompt)}
                data-testid="cli-copy-skill-prompt-btn"
              >
                <span>
                  {copiedId === 'cli-skill-prompt'
                    ? t.app.copied
                    : isZh
                      ? '复制 Agent 指令'
                      : 'Copy Agent Prompt'}
                </span>
              </Button>
            </div>
          </div>

          <div className="otv-cli-prompt-preview">
            <RiTerminalLine size={14} className="otv-cli-prompt-icon" aria-hidden="true" />
            <span className="otv-cli-prompt-text">{skillPrompt}</span>
          </div>

          <div className="otv-cli-agent-footer">
            <Link to="/skills" className="otv-link-action">
              {isZh ? '前往技能广场 →' : 'Browse Skills →'}
            </Link>
            <Link to="/mcp-hub" className="otv-link-action">
              {isZh ? '需要原生 MCP 协议？前往 Connect apps →' : 'Prefer native MCP protocol? Go to Connect apps →'}
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
