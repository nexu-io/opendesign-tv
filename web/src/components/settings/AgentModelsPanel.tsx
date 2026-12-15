import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { RefreshCw, Undo2 } from 'lucide-react';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import type {
  AgentId,
  AgentModelsStatus,
  AgentStatus,
  PreviewResult,
  RestoreResult,
} from '@shared/agent-models';
import { api, ApiError, type AgentModel } from '../../api/client';
import { useAppStore } from '../../store/useAppStore';
import { tx } from '@/i18n/runtime';

function canRestore(agent: AgentStatus) {
  return agent.state === 'switched' || agent.state === 'drifted';
}

function describeState(agent: AgentStatus, zh: boolean) {
  switch (agent.state) {
    case 'not-installed': return tx('未安装', 'Not installed');
    case 'unsupported': return tx('不支持', 'Unsupported');
    case 'original': return tx('原配置', 'Original configuration');
    case 'drifted': return tx('配置被外部改动', 'Configuration changed externally');
    case 'switched':
      if (!agent.model) return tx('已保存 GO 配置', 'GO configuration saved');
      return [tx('已切到 GO', 'Using GO'), agent.model].join(' · ');
  }
}

function errorCode(error: unknown) {
  if (error instanceof ApiError) {
    return (error.body as { error?: { code?: string } } | undefined)?.error?.code;
  }
}

function describeError(code: string | undefined, zh: boolean) {
  switch (code) {
    case 'not_signed_in': return tx('请先登录 OpenDesign GO。', 'Sign in to OpenDesign GO first.');
    case 'key_missing': return tx('请重新授权 OpenDesign GO。', 'Reauthorize OpenDesign GO to continue.');
    case 'unsupported': return tx('此 Agent 暂不支持切换。', 'This Agent does not support switching.');
    case 'conflict': return tx('配置已变动，请刷新后重试。', 'Configuration changed. Refresh and try again.');
    case 'preview_expired': return tx('预览已过期，请重新预览。', 'Preview expired. Preview the changes again.');
    case 'link_failed': return tx('拉取 GO 模型失败，请检查网络后重试。', 'Could not load GO models. Check your connection and try again.');
    case 'forbidden': return tx('仅允许从本机 OpenTV 页面操作。', 'Use the OpenTV page on this computer to make changes.');
    case 'invalid_request': return tx('请求无效，请刷新页面后重试。', 'Invalid request. Refresh the page and try again.');
    case 'invalid_state': return tx('切换记录已损坏或版本不受支持。', 'The saved switching data is damaged or uses an unsupported version.');
    case 'recovery_failed': return tx('部分配置文件恢复失败，请检查备份后重试。', 'Some configuration files could not be recovered. Check the backups and try again.');
    case 'lock_lost': return tx('配置文件锁已失效，请刷新状态后重试。', 'The configuration lock was lost. Refresh the status and try again.');
    case 'write_failed': return tx('无法写入配置，请检查文件权限或配置文件格式。', 'Could not save changes. Check file permissions or the configuration format.');
    default: return tx('操作失败，请刷新状态后重试。', 'Operation failed. Refresh the status and try again.');
  }
}

export function AgentModelsPanel({ status, setStatus }: {
  status?: AgentModelsStatus;
  setStatus: Dispatch<SetStateAction<AgentModelsStatus | undefined>>;
}) {
  const locale = useAppStore((s) => s.locale);
  const zh = locale === 'zh-CN';
  const setSection = useAppStore((s) => s.setSettingsSection);
  const generation = useRef(0);
  const restoring = useRef(false);
  const [writing, setWriting] = useState(false);
  const [selected, setSelected] = useState<AgentStatus>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [conflicts, setConflicts] = useState<RestoreResult['conflicts']>([]);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    if (restoring.current) return;
    const request = ++generation.current;
    setBusy(true);
    setError('');
    setNotice('');
    setConflicts([]);
    api.getAgentModelsStatus().then((result) => {
      if (!Array.isArray(result?.agents)) throw new Error('Invalid Agent status');
      if (generation.current === request) setStatus(result);
    }).catch(() => {
      if (generation.current === request) {
        setError(tx('无法读取本机 Agent 状态，请刷新重试。', 'Could not load Agent status. Refresh to retry.'));
      }
    }).finally(() => {
      if (generation.current === request) setBusy(false);
    });
    return () => { generation.current++; };
  }, [refresh, locale, setStatus]);

  function updateAgents(updates: AgentStatus[]) {
    void useAppStore.getState().refreshAgents();
    // A single-agent restore can return only the affected row.
    setStatus((prev) => prev && ({
      ...prev,
      agents: prev.agents.map((row) => updates.find((item) => item.id === row.id) ?? row),
    }));
  }

  async function restore(id: AgentId | 'all') {
    if (restoring.current) return;
    restoring.current = true;
    generation.current++;
    setWriting(true);
    setBusy(true);
    setError('');
    setNotice('');
    setConflicts([]);
    try {
      const result = await api.restoreAgentModels(id);
      updateAgents(result.agents);
      setConflicts(result.conflicts);
      if (!result.conflicts.length) {
        setNotice(tx('已恢复原配置。', 'Original configuration restored.'));
      }
    } catch (err) {
      setError(describeError(errorCode(err), zh));
    } finally {
      restoring.current = false;
      setWriting(false);
      setBusy(false);
    }
  }

  if (!status) {
    if (!error) return null;
    return (
      <div role="alert" className="otv-sc-section-bar otv-go-notice">
        {error}
        <Button variant="secondary" disabled={busy} onClick={() => setRefresh(n => n + 1)}>
          {tx('重试', 'Retry')}
        </Button>
      </div>
    );
  }

  const feedback = (
    <>
      {error && <div role="alert" className="otv-go-notice">{error}</div>}
      {notice && <div role="status" className="otv-go-notice otv-go-success">{notice}</div>}
      {conflicts.length > 0 && (
        <div role="alert" className="otv-go-notice">
          {conflicts.map(({ agent, file, field }) => (
            <div key={JSON.stringify([agent, file, field])}>
              <strong>{status?.agents.find((a) => a.id === agent)?.displayName ?? agent}</strong>
              {' · '}<code>{file} · {field}</code>
              <div>{tx('已保留这个字段的用户修改，未自动恢复。', 'Your change to this field was kept and was not restored automatically.')}</div>
            </div>
          ))}
        </div>
      )}
    </>
  );

  if (!status.enabled) {
    const saved = status.agents.filter(canRestore);
    if (!saved.length) return null;
    return (
      <section className="otv-sc-card">
        {feedback}
        {saved.map(agent => (
          <div className="otv-sc-row" key={agent.id} data-agent={agent.id}>
            <strong className="otv-sc-row-label">{agent.displayName}</strong>
            <Button variant="secondary" disabled={writing} onClick={() => void restore(agent.id)}>
              {tx('恢复原配置', 'Restore original')}
            </Button>
          </div>
        ))}
      </section>
    );
  }

  const authError = !status?.signedIn ? 'not_signed_in' : !status.keyReady ? 'key_missing' : undefined;
  const refreshLabel = tx('刷新状态', 'Refresh status');
  return (
    <>
      <div className="otv-sc-page-header">
        <h1 className="otv-sc-page-title">OpenDesign GO</h1>
        <p className="otv-sc-page-desc">
          {tx('为本机 Agent 切换默认模型。终端中也会生效，可随时恢复原配置。', 'Change default models on this computer, including in the terminal. Restore your original settings anytime.')}
        </p>
      </div>
      {status && authError && (
        <div className="otv-sc-section-bar otv-go-notice">
          {describeError(authError, zh)}
          <Button variant="secondary" onClick={() => setSection('account')}>
            {tx('前往账号设置', 'Account settings')}
          </Button>
        </div>
      )}
      {feedback}
      <section className="otv-sc-card otv-go">
        <div className="otv-sc-card-head">
          <div className="otv-sc-row-actions">
            <h2 className="otv-sc-card-title">{tx('本机 Agent', 'Local Agents')}</h2>
            <IconButton variant="ghost" size="sm" title={refreshLabel} aria-label={refreshLabel}
              icon={<RefreshCw size={13} />} disabled={busy} onClick={() => setRefresh((n) => n + 1)} />
          </div>
          <Button variant="secondary" icon={<Undo2 size={13} />}
            disabled={writing || !status?.agents.some(canRestore)} onClick={() => void restore('all')}>
            {tx('全部恢复', 'Restore all')}
          </Button>
        </div>
        {status?.agents.length === 0 && (
          <div className="otv-sc-empty">
            {tx('暂无可管理的 Agent。', 'No Agents available to manage.')}
          </div>
        )}
        {status?.agents.map((agent) => (
          <div key={agent.id} className="otv-sc-row" data-agent={agent.id}>
            <div className="otv-sc-row-info">
              <div className="otv-sc-detail-title-row">
                <strong className="otv-sc-row-label">{agent.displayName}</strong>
                {agent.installed ? (
                  <span className="otv-sc-pill otv-sc-pill--success">{tx('已安装', 'Installed')}</span>
                ) : canRestore(agent) && (
                  <span className="otv-sc-pill">{tx('未安装', 'Not installed')}</span>
                )}
              </div>
              <div className="otv-sc-row-desc" data-state={agent.state}>{describeState(agent, zh)}</div>
              {agent.notes.map((note, i) => <div key={i} className="otv-sc-row-desc">{note}</div>)}
            </div>
            {canRestore(agent) && (
              <Button variant="secondary" disabled={writing} onClick={() => void restore(agent.id)}>
                {tx('恢复原配置', 'Restore original')}
              </Button>
            )}
            {agent.state !== 'switched' && (
              <Button variant="primary" disabled={busy || !!authError || !agent.installed || !['original', 'drifted'].includes(agent.state)}
                onClick={() => setSelected(agent)}>
                {tx('使用 OpenDesign GO', 'Use OpenDesign GO')}
              </Button>
            )}
          </div>
        ))}
      </section>
      {selected && (
        <SwitchDialog agent={selected} zh={zh} onClose={() => setSelected(undefined)}
          onAuthError={(signedIn) => {
            setStatus((prev) => prev && ({ ...prev, signedIn, keyReady: false }));
            setSelected(undefined);
          }}
          onEnabled={(agent) => {
            generation.current++;
            setBusy(false);
            updateAgents([agent]);
            setSelected(undefined);
            setConflicts([]);
            setError('');
            setNotice([agent.displayName, describeState(agent, zh), agent.restartHint].filter(Boolean).join(' · '));
          }} />
      )}
    </>
  );
}

interface SwitchDialogProps {
  agent: AgentStatus;
  zh: boolean;
  onClose: () => void;
  onAuthError: (signedIn: boolean) => void;
  onEnabled: (agent: AgentStatus) => void;
}

function SwitchDialog({ agent, zh, onClose, onAuthError, onEnabled }: SwitchDialogProps) {
  const mountedRef = useRef(false);
  const advancing = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const [models, setModels] = useState<AgentModel[]>([]);
  const [model, setModel] = useState('');
  const [preview, setPreview] = useState<PreviewResult>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const element = dialog.current!;
    mountedRef.current = true;
    element.showModal();
    let cancelled = false;
    api.listAgentModels(agent.id).then(({ models }) => {
      if (cancelled) return;
      setModels(models);
      setModel((models.find((m) => m.recommended) ?? models[0])?.id ?? '');
      if (!models.length) setError(tx('暂无可用模型。', 'No models available.'));
    }).catch((err) => {
      if (!cancelled) handleFailure(err);
    });
    return () => {
      mountedRef.current = false;
      cancelled = true;
      element.close();
    };
  }, [agent.id]);

  function handleFailure(err: unknown) {
    const code = errorCode(err);
    if (code === 'not_signed_in' || code === 'key_missing') {
      onAuthError(code === 'key_missing');
      return;
    }
    setPreview(undefined);
    setError(describeError(code, zh));
  }

  async function advance() {
    if (advancing.current || !mountedRef.current) return;
    advancing.current = true;
    setBusy(true);
    setError('');
    try {
      if (preview) {
        const enabled = await api.enableAgentModel(agent.id, model, preview.previewId);
        if (mountedRef.current) onEnabled(enabled);
      } else {
        const changes = await api.previewAgentModel(agent.id, model);
        if (mountedRef.current) setPreview(changes);
      }
    } catch (err) {
      if (mountedRef.current) handleFailure(err);
    } finally {
      advancing.current = false;
      if (mountedRef.current) setBusy(false);
    }
  }

  return (
    <dialog className="otv-go-dialog" ref={dialog} aria-labelledby="go-title"
      onKeyDown={(event) => event.stopPropagation()}
      onClose={(event) => {
        if (!event.currentTarget.open && mountedRef.current) {
          mountedRef.current = false;
          onClose();
        }
      }}
      onCancel={(event) => { if (advancing.current) event.preventDefault(); }}>
      <h2 className="otv-sc-detail-title" id="go-title">
        {agent.displayName} · {preview ? (tx('确认切换', 'Confirm switch')) : (tx('选择模型', 'Choose a model'))}
      </h2>
      {preview ? (
        <>
          <p>{tx('将把这台电脑上 {0} 的默认模型改为 {1}（OpenDesign GO），终端里也会生效。可随时恢复原配置。', 'This changes the default model for {0} on this computer to {1} (OpenDesign GO), including in the terminal. You can restore the original configuration anytime.', [agent.displayName, model])}</p>
          <div className="otv-go-notice">
            <div>{tx('套餐额度用完后，会从钱包按量扣费。', 'Once your plan allowance runs out, usage will be charged to your wallet.')}</div>
            {agent.id === 'antigravity' && (
              <div>{tx('使用 OpenDesign GO 期间，Antigravity 无法使用 Google 登录。', 'Google sign-in is unavailable in Antigravity while using OpenDesign GO.')}</div>
            )}
            {preview.warnings.map((warning, i) => <div key={i}>{warning}</div>)}
          </div>
          <h3 className="otv-sc-card-title">{tx('配置变更预览', 'Configuration changes')}</h3>
          {preview.files.map(({ path, changes }) => (
            <div key={path} className="otv-go-file">
              <strong>{path}</strong>
              {changes.map(({ field, before, after }, i) => {
                const sensitive = /key|token|secret|password|credential|auth|bearer|cookie/i.test(field)
                  || [before, after].some(value => /^\s*(sk-|Bearer\s)/i.test(value ?? ''));
                return (
                  <div key={i}>
                    <code>{field}</code>
                    <span>{sensitive ? '••••••' : `${before ?? '—'} → ${after ?? '—'}`}</span>
                  </div>
                );
              })}
            </div>
          ))}
        </>
      ) : (
        <label className="otv-sc-field">
          <span>{tx('OpenDesign GO 模型', 'OpenDesign GO model')}</span>
          <select className="otv-sc-input" value={model} disabled={busy || !models.length}
            onChange={(event) => setModel(event.target.value)}>
            {!models.length && <option value="">{error ? '—' : tx('加载中…', 'Loading…')}</option>}
            {models.map((m) => (
              <option value={m.id} key={m.id}>
                {m.name || m.id}{m.recommended ? (tx('（推荐）', ' (Recommended)')) : ''}
              </option>
            ))}
          </select>
        </label>
      )}
      {error && <div role="alert" className="otv-go-notice">{error}</div>}
      <footer>
        <Button variant="ghost" disabled={busy} onClick={onClose}>{tx('取消', 'Cancel')}</Button>
        {preview && <Button variant="secondary" disabled={busy} onClick={() => setPreview(undefined)}>
          {tx('上一步', 'Back')}
        </Button>}
        <Button variant="primary" loading={busy} disabled={busy || !model || (!!preview && !preview.previewId)}
          onClick={() => void advance()}>
          {preview ? (tx('确认切换', 'Confirm switch')) : (tx('预览更改', 'Preview changes'))}
        </Button>
      </footer>
    </dialog>
  );
}
