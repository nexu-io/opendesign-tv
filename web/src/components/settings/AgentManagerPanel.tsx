import { useState } from 'react';
import { Bot, Plus, RefreshCw, Terminal } from 'lucide-react';
import { Button } from 'open-design-ui/button';
import { useAppStore, useI18n } from '../../store/useAppStore';
import { tx } from '@/i18n/runtime';

export function AgentManagerPanel() {
  const t = useI18n();
  const locale = useAppStore((s) => s.locale);
  const localAgents = useAppStore((s) => s.localAgents);
  const refreshAgents = useAppStore((s) => s.refreshAgents);
  const addCustomAgent = useAppStore((s) => s.addCustomAgent);
  const pushToast = useAppStore((s) => s.pushToast);

  const [showCustomForm, setShowCustomForm] = useState(false);
  const [label, setLabel] = useState('');
  const [bin, setBin] = useState('');
  const [args, setArgs] = useState('--prompt {prompt}');
  const [description, setDescription] = useState('');

  const handleAdd = async () => {
    if (!label.trim() || !bin.trim()) return;
    await addCustomAgent({
      id: `custom-${Date.now().toString(36)}`,
      label: label.trim(),
      bin: bin.trim(),
      installed: true,
      models: [],
      supportsMcp: true,
      isCustom: true,
      argsTemplate: args.split(/\s+/).filter(Boolean),
      description: description.trim() || undefined,
    });
    setLabel('');
    setBin('');
    setDescription('');
    setShowCustomForm(false);
    pushToast(tx('已添加本地 CLI Agent', 'Custom CLI agent saved'), 'success');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }} data-testid="agent-manager-panel">
      <div className="otv-form-row" style={{ flexWrap: 'wrap', gap: 10 }}>
        <div style={{ minWidth: 0, flex: '1 1 220px' }}>
          <div style={{ fontWeight: 600, fontSize: 14 }}>
            {tx('本地 Agent CLI 发现与配置', 'Local CLI Agent Discovery & Custom Agents')}
          </div>
          <div className="otv-muted" style={{ fontSize: 12, marginTop: 2 }}>
            {tx('自动扫描本机已安装的 Codex、Antigravity、Claude Code、OpenCode 并支持自定义 CLI Agent', 'Detects Codex, Antigravity, Claude Code, OpenCode and supports custom local CLI agents')}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', flexShrink: 0 }}>
          <Button
            type="button"
            variant="secondary"
            size="lg"
            icon={<RefreshCw size={13} aria-hidden="true" />}
            onClick={() => void refreshAgents()}
          >
            <span>{t.app.refresh}</span>
          </Button>
          <Button
            type="button"
            variant="primary"
            size="lg"
            icon={<Plus size={13} aria-hidden="true" />}
            onClick={() => setShowCustomForm((v) => !v)}
          >
            <span>{tx('添加自定义 Agent', 'Add Custom Agent')}</span>
          </Button>
        </div>
      </div>

      {showCustomForm && (
        <div className="otv-card otv-card-pad" style={{ background: 'var(--otv-surface-2)', gap: 10 }}>
          <div className="otv-grid-2">
            <div className="otv-form-stack">
              <label className="otv-muted" style={{ fontSize: 11 }}>Label</label>
              <input
                className="otv-input"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="My Local Agent"
              />
            </div>
            <div className="otv-form-stack">
              <label className="otv-muted" style={{ fontSize: 11 }}>Binary / Command</label>
              <input
                className="otv-input"
                value={bin}
                onChange={(e) => setBin(e.target.value)}
                placeholder="/usr/local/bin/my-agent"
              />
            </div>
            <div className="otv-form-stack">
              <label className="otv-muted" style={{ fontSize: 11 }}>Args Template</label>
              <input
                className="otv-input"
                value={args}
                onChange={(e) => setArgs(e.target.value)}
              />
            </div>
            <div className="otv-form-stack">
              <label className="otv-muted" style={{ fontSize: 11 }}>Description</label>
              <input
                className="otv-input"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button type="button" variant="secondary" size="lg" onClick={() => setShowCustomForm(false)}>
              {t.app.cancel}
            </Button>
            <Button type="button" variant="primary" size="lg" onClick={() => void handleAdd()}>
              {t.app.save}
            </Button>
          </div>
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div
          className="otv-card otv-card-pad"
          style={{ background: 'var(--otv-surface-2)', gap: 6 }}
        >
          <div className="otv-form-row">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Bot size={15} className="otv-accent-text" />
              <strong>{tx('OpenTV 内置创作 Agent', 'OpenTV Native Creative Agent')}</strong>
            </div>
            <span className="otv-badge otv-badge-success">Built-in</span>
          </div>
          <div className="otv-muted" style={{ fontSize: 12 }}>
            {tx('原生集成画布工具调用（添加节点、连线、运行、FFmpeg 合成），支持任何已配置的文本大模型。', 'Native function-calling agent operating directly on canvas nodes, DAG runs, and FFmpeg stitching.')}
          </div>
        </div>

        {localAgents.map((agent) => (
          <div
            key={agent.id}
            className="otv-card otv-card-pad"
            style={{ background: 'var(--otv-surface-2)', gap: 6 }}
          >
            <div className="otv-form-row" style={{ flexWrap: 'wrap', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
                <Terminal size={15} className="otv-muted" />
                <strong>{agent.label}</strong>
                {agent.version && <span className="otv-badge">{agent.version}</span>}
                {agent.supportsMcp && <span className="otv-badge otv-badge-cyan">MCP</span>}
              </div>
              <span className={`otv-badge ${agent.installed ? 'otv-badge-success' : ''}`}>
                {agent.installed ? t.plugins.installed : t.plugins.notInstalled}
              </span>
            </div>
            <div
              className="otv-subtle"
              style={{
                fontSize: 11,
                fontFamily: 'var(--otv-font-mono)',
                wordBreak: 'break-all',
              }}
            >
              bin: {agent.bin} {agent.auth ? `· auth: ${agent.auth}` : ''}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
