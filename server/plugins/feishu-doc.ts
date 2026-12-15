import { execFile as execFileCallback } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  FeishuApiBase,
  FeishuAuthMode,
  FeishuCheckResult,
  FeishuCliSetupState,
  FeishuDocType,
  FeishuLarkCliStatus,
  FeishuOpenApiStatus,
  FeishuTablePreview,
  FetchedDocumentResult,
} from '../../shared/types.ts';
import { findExecutable, localPath, pathCandidates } from '../executables.ts';
import { redactSecrets } from '../mcp/doctor.ts';
import { PluginError } from './errors.ts';
import {
  extractTitleFromMarkdown,
  MAX_MARKDOWN_CHARS,
  parseStructuredShotsFromMarkdown,
} from './markdown-import.ts';

const execFileAsync = promisify(execFileCallback);

const ALLOWED_FEISHU_DOMAINS = ['feishu.cn', 'larksuite.com', 'larkoffice.com'] as const;
const STRICT_HOSTNAME_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
const STRICT_DOC_TOKEN_RE = /^[A-Za-z0-9]{12,64}$/;
const STRICT_MEDIA_TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{7,79}$/;
const STRICT_TABLE_ID_RE = /^tbl[A-Za-z0-9_-]{3,64}$/;
const STRICT_VIEW_ID_RE = /^vew[A-Za-z0-9_-]{3,64}$/;
const STRICT_SHEET_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

const CLI_STATUS_TIMEOUT_MS = 10_000;
const CLI_FETCH_TIMEOUT_MS = 30_000;
const CLI_MEDIA_TIMEOUT_MS = 30_000;
const CLI_MAX_BUFFER_BYTES = 10 * 1024 * 1024;
const HTTP_TIMEOUT_MS = 20_000;
const MAX_OPENAPI_PAGES = 10;
export const MAX_FEISHU_TABLE_ROWS = 120;
export const MAX_FEISHU_TABLE_COLS = 30;
export const MAX_FEISHU_DOWNLOAD_IMAGES = 8;
export const MAX_FEISHU_IMAGE_BYTES = 10 * 1024 * 1024;

export interface ParsedFeishuDoc {
  docType: FeishuDocType;
  token: string;
  host?: string;
  brand: FeishuApiBase;
  canonicalUrl?: string;
  cliTarget: string;
  tableId?: string;
  viewId?: string;
  sheetId?: string;
}

export type ExecFileLike = (
  file: string,
  args: readonly string[],
  options?: {
    cwd?: string;
    timeout?: number;
    maxBuffer?: number;
    windowsHide?: boolean;
    env?: NodeJS.ProcessEnv;
  },
) => Promise<{ stdout: string; stderr: string }>;

export interface FeishuPluginDeps {
  execFile?: ExecFileLike;
  findLarkCli?: () => Promise<string | undefined>;
  fetch?: typeof fetch;
  env?: Readonly<Record<string, string | undefined>>;
  /** Test-only override; never wired from HTTP input. */
  openApiOriginOverride?: string;
}

export interface FeishuOpenApiCredentials {
  appId?: string;
  appSecret?: string;
  apiBase: FeishuApiBase;
  preferredMode: FeishuAuthMode;
  source: 'config' | 'env' | 'none';
  appSecretPreview?: string;
}

function isAllowedFeishuHostname(hostname: string): FeishuApiBase | null {
  const lower = hostname.trim().toLowerCase();
  if (!STRICT_HOSTNAME_RE.test(lower)) return null;
  for (const domain of ALLOWED_FEISHU_DOMAINS) {
    if (lower === domain || lower.endsWith(`.${domain}`)) {
      return domain === 'feishu.cn' ? 'feishu' : 'lark';
    }
  }
  return null;
}

export function parseFeishuDocInput(rawInput: string): ParsedFeishuDoc {
  if (typeof rawInput !== 'string') {
    throw new PluginError('FEISHU_INVALID_INPUT', 'Feishu document URL or token is required.', 400);
  }
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new PluginError('FEISHU_INVALID_INPUT', 'Feishu document URL or token cannot be empty.', 400);
  }
  if (trimmed.length > 2048) {
    throw new PluginError('FEISHU_INVALID_INPUT', 'Feishu document URL is too long.', 400);
  }
  if (/[\x00-\x1f\x7f\s\\]/.test(trimmed)) {
    throw new PluginError(
      'FEISHU_INVALID_INPUT',
      'Feishu document URL or token contains invalid whitespace or control characters.',
      400,
    );
  }

  // URL form
  if (trimmed.includes('://') || trimmed.includes('/')) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new PluginError(
        'FEISHU_INVALID_URL',
        'Invalid Feishu document URL. Expected https://<tenant>.feishu.cn/docx/<token> or /wiki/<token>.',
        400,
      );
    }

    if (parsed.protocol !== 'https:') {
      throw new PluginError(
        'FEISHU_UNSAFE_URL',
        'Only HTTPS Feishu / Lark document URLs are allowed.',
        400,
      );
    }
    if (parsed.username || parsed.password || parsed.port) {
      throw new PluginError(
        'FEISHU_UNSAFE_URL',
        'Feishu URL must not include credentials or custom ports.',
        400,
      );
    }

    const brand = isAllowedFeishuHostname(parsed.hostname);
    if (!brand) {
      throw new PluginError(
        'FEISHU_UNTRUSTED_HOST',
        'Untrusted host. Only *.feishu.cn, *.larksuite.com, and *.larkoffice.com URLs are allowed.',
        400,
      );
    }

    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    const match = cleanPath.match(/^\/(docx|wiki|base|sheets|spreadsheets)\/([A-Za-z0-9]{12,64})$/);
    if (!match) {
      const unsupported = cleanPath.match(/^\/(slides|mindnotes|docs|file|drive)\b/i);
      if (unsupported) {
        throw new PluginError(
          'FEISHU_UNSUPPORTED_DOC_TYPE',
          `Unsupported Feishu resource type "/${unsupported[1]}". Supported types: /docx/, /wiki/, /base/, and /sheets/.`,
          400,
        );
      }
      throw new PluginError(
        'FEISHU_INVALID_URL',
        'Invalid Feishu resource path. Expected /docx/<token>, /wiki/<token>, /base/<token>, or /sheets/<token>.',
        400,
      );
    }

    const rawKind = match[1];
    const docType: FeishuDocType = rawKind === 'spreadsheets' ? 'sheets' : (rawKind as FeishuDocType);
    const token = match[2];
    const host = parsed.hostname.toLowerCase();

    let tableId: string | undefined;
    let viewId: string | undefined;
    let sheetId: string | undefined;
    if (docType === 'base' || docType === 'wiki') {
      const rawTable = parsed.searchParams.get('table')?.trim();
      if (rawTable && STRICT_TABLE_ID_RE.test(rawTable)) {
        tableId = rawTable;
      }
      const rawView = parsed.searchParams.get('view')?.trim();
      if (rawView && STRICT_VIEW_ID_RE.test(rawView)) {
        viewId = rawView;
      }
    }
    if (docType === 'sheets' || docType === 'wiki') {
      const rawSheet = parsed.searchParams.get('sheet')?.trim();
      if (rawSheet && STRICT_SHEET_ID_RE.test(rawSheet)) {
        sheetId = rawSheet;
      }
    }

    const canonicalBase = `https://${host}/${docType}/${token}`;
    const canonicalQs = new URLSearchParams();
    if (tableId) canonicalQs.set('table', tableId);
    if (viewId) canonicalQs.set('view', viewId);
    if (sheetId) canonicalQs.set('sheet', sheetId);
    const canonicalUrl = canonicalQs.size > 0 ? `${canonicalBase}?${canonicalQs.toString()}` : canonicalBase;

    return {
      docType,
      token,
      host,
      brand,
      canonicalUrl,
      cliTarget: canonicalBase,
      ...(tableId ? { tableId } : {}),
      ...(viewId ? { viewId } : {}),
      ...(sheetId ? { sheetId } : {}),
    };
  }

  // Pure document token form
  if (!STRICT_DOC_TOKEN_RE.test(trimmed)) {
    throw new PluginError(
      'FEISHU_INVALID_TOKEN',
      'Invalid Feishu document token. Expected a 12-64 character alphanumeric token or a valid Feishu/Lark /docx/ or /wiki/ URL.',
      400,
    );
  }

  return {
    docType: 'unknown',
    token: trimmed,
    brand: 'feishu',
    cliTarget: trimmed,
  };
}

export function validateFeishuMediaToken(rawToken: string): string {
  const trimmed = String(rawToken ?? '').trim();
  if (!STRICT_MEDIA_TOKEN_RE.test(trimmed)) {
    throw new PluginError('FEISHU_INVALID_MEDIA_TOKEN', 'Invalid Feishu media token.', 400);
  }
  return trimmed;
}

export function resolveFeishuApiOrigin(
  apiBase: FeishuApiBase,
  deps?: FeishuPluginDeps,
): string {
  if (deps?.openApiOriginOverride) {
    return deps.openApiOriginOverride.replace(/\/+$/, '');
  }
  return apiBase === 'lark' ? 'https://open.larksuite.com' : 'https://open.feishu.cn';
}

async function defaultExecFile(
  file: string,
  args: readonly string[],
  options?: {
    cwd?: string;
    timeout?: number;
    maxBuffer?: number;
    windowsHide?: boolean;
    env?: NodeJS.ProcessEnv;
  },
): Promise<{ stdout: string; stderr: string }> {
  const res = await execFileAsync(file, [...args], {
    ...(options?.cwd ? { cwd: options.cwd } : {}),
    timeout: options?.timeout ?? CLI_FETCH_TIMEOUT_MS,
    maxBuffer: options?.maxBuffer ?? CLI_MAX_BUFFER_BYTES,
    windowsHide: options?.windowsHide ?? true,
    env: options?.env,
    encoding: 'utf8',
  });
  return {
    stdout: typeof res.stdout === 'string' ? res.stdout : String(res.stdout ?? ''),
    stderr: typeof res.stderr === 'string' ? res.stderr : String(res.stderr ?? ''),
  };
}

function buildLarkCliEnv(deps?: FeishuPluginDeps): NodeJS.ProcessEnv {
  return {
    ...(deps?.env ?? process.env),
    LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1',
    LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1',
  };
}

export function collectLarkCliCandidates(
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
): Array<string | undefined> {
  // On Windows, Node >= 22.18 rejects .cmd/.bat shims via shell-free execFile (EINVAL).
  // @larksuite/cli exposes `bin: { "lark-cli": "scripts/run.js" }` (producing lark-cli.cmd in PATH)
  // while bundling the native Go binary at `node_modules/@larksuite/cli/bin/lark-cli.exe`.
  const names = platform === 'win32' ? ['lark-cli.exe'] : ['lark-cli'];
  const explicitBin = env.OPENTV_LARK_CLI_BIN?.trim() || undefined;
  const safeExplicitBin =
    explicitBin && (platform !== 'win32' || explicitBin.toLowerCase().endsWith('.exe'))
      ? explicitBin
      : undefined;
  const candidates: Array<string | undefined> = [
    safeExplicitBin,
    ...pathCandidates(names, env.PATH ?? '', platform),
  ];

  if (platform === 'win32') {
    const seenWinDirs = new Set<string>();
    const addWinNpmRoot = (dir: string | undefined) => {
      const clean = dir && localPath(dir, 'win32');
      if (!clean || seenWinDirs.has(clean.toLowerCase())) return;
      seenWinDirs.add(clean.toLowerCase());
      candidates.push(
        path.win32.join(clean, 'node_modules', '@larksuite', 'cli', 'bin', 'lark-cli.exe'),
        path.win32.join(clean, '..', 'node_modules', '@larksuite', 'cli', 'bin', 'lark-cli.exe'),
      );
    };
    for (const entry of (env.PATH ?? '').split(path.win32.delimiter)) {
      addWinNpmRoot(entry);
    }
    if (env.APPDATA) {
      addWinNpmRoot(path.win32.join(env.APPDATA, 'npm'));
    }
  } else {
    const home = os.homedir();
    candidates.push(
      path.join(path.dirname(process.execPath), 'lark-cli'),
      '/opt/homebrew/bin/lark-cli',
      '/usr/local/bin/lark-cli',
      path.join(home, '.local', 'bin', 'lark-cli'),
      path.join(home, '.npm-global', 'bin', 'lark-cli'),
    );
  }
  return candidates;
}

export async function findLarkCliBinary(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<string | undefined> {
  return findExecutable(collectLarkCliCandidates(env, process.platform));
}

function redactFeishuMessage(
  raw: string,
  extraSecrets: Record<string, string | undefined> = {},
): string {
  return redactSecrets(raw, { ...process.env, ...extraSecrets });
}

interface ParsedLarkCliError {
  message: string;
  isAuth: boolean;
  missingScopes?: string[];
}

function formatLarkCliErrorEnvelope(
  rawJsonText: string,
  extraSecrets: Record<string, string | undefined> = {},
  domainHint: 'docs' | 'base' | 'sheets' = 'docs',
): ParsedLarkCliError | null {
  const trimmed = rawJsonText.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(trimmed) as {
      ok?: unknown;
      error?: {
        type?: unknown;
        subtype?: unknown;
        message?: unknown;
        hint?: unknown;
        missing_scopes?: unknown;
      };
      message?: unknown;
    };
    if (!parsed || typeof parsed !== 'object' || parsed.ok !== false) return null;
    const errObj = parsed.error && typeof parsed.error === 'object' ? parsed.error : undefined;
    const baseMsg = String(errObj?.message || parsed.message || 'lark-cli returned an error').trim();
    const missingScopes = Array.isArray(errObj?.missing_scopes)
      ? errObj.missing_scopes.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      : [];
    const hint = typeof errObj?.hint === 'string' && errObj.hint.trim() ? errObj.hint.trim() : undefined;
    const subtype = typeof errObj?.subtype === 'string' ? errObj.subtype : '';
    const errType = typeof errObj?.type === 'string' ? errObj.type : '';

    const parts = [baseMsg];
    if (missingScopes.length > 0) {
      parts.push(`Missing scopes: ${missingScopes.join(', ')}`);
    }
    if (hint) {
      parts.push(hint);
    } else if (missingScopes.length > 0) {
      parts.push(`Run \`lark-cli auth login --domain ${domainHint}\` to grant read permissions.`);
    }

    const isAuth =
      errType === 'authorization' ||
      errType === 'authentication' ||
      subtype === 'missing_scope' ||
      missingScopes.length > 0 ||
      /login|unauth|token|permission|scope|401|403/i.test(baseMsg);

    return {
      message: redactFeishuMessage(parts.join(' · '), extraSecrets),
      isAuth,
      ...(missingScopes.length > 0 ? { missingScopes } : {}),
    };
  } catch {
    return null;
  }
}

function extractErrorOutput(
  error: unknown,
  extraSecrets: Record<string, string | undefined> = {},
  domainHint: 'docs' | 'base' | 'sheets' = 'docs',
): ParsedLarkCliError {
  if (error && typeof error === 'object') {
    const err = error as Error & { stderr?: string; stdout?: string; code?: string | number; killed?: boolean };
    if (err.killed) return { message: 'Command timed out', isAuth: false };
    for (const candidate of [err.stderr, err.stdout]) {
      if (typeof candidate === 'string' && candidate.trim()) {
        const envelope = formatLarkCliErrorEnvelope(candidate, extraSecrets, domainHint);
        if (envelope) return envelope;
      }
    }
    const pieces = [err.stderr?.trim(), err.stdout?.trim(), err.message?.trim()].filter(Boolean);
    const message = redactFeishuMessage(pieces.join(' | ') || 'Unknown CLI error', extraSecrets);
    return {
      message,
      isAuth: /login|unauth|token|permission|scope|401|403/i.test(message),
    };
  }
  const message = redactFeishuMessage(String(error ?? 'Unknown error'), extraSecrets);
  return {
    message,
    isAuth: /login|unauth|token|permission|scope|401|403/i.test(message),
  };
}

export async function checkLarkCliStatus(
  deps: FeishuPluginDeps = {},
): Promise<FeishuLarkCliStatus> {
  const env = deps.env ?? process.env;
  const bin = deps.findLarkCli ? await deps.findLarkCli() : await findLarkCliBinary(env);
  if (!bin) {
    return {
      installed: false,
      loggedIn: false,
      identity: 'none',
      setupState: 'not_installed',
      recommendedCommand: 'npx @larksuite/cli@latest install',
      message: 'lark-cli not found in PATH',
    };
  }

  const runExec = deps.execFile ?? defaultExecFile;
  const childEnv = buildLarkCliEnv(deps);
  let version: string | undefined;
  try {
    const verRes = await runExec(bin, ['--version'], {
      timeout: 5_000,
      maxBuffer: 64 * 1024,
      windowsHide: true,
      env: childEnv,
    });
    const m = (verRes.stdout || verRes.stderr).match(/(\d+\.\d+\.\d+[^\s]*)/);
    version = m?.[1] || verRes.stdout.trim().slice(0, 64) || undefined;
  } catch {
    // Non-fatal; continue to auth status check
  }

  try {
    const authRes = await runExec(bin, ['auth', 'status', '--json'], {
      timeout: CLI_STATUS_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
      env: childEnv,
    });
    const rawParsed = JSON.parse(authRes.stdout) as {
      ok?: boolean;
      data?: Record<string, unknown>;
      appId?: string;
      app_id?: string;
      configured?: boolean;
      brand?: string;
      identity?: string;
      message?: string;
      error?: { message?: string; hint?: string };
      identities?: {
        user?: {
          status?: string;
          available?: boolean;
          userName?: string;
          tokenStatus?: string;
          scope?: string;
          message?: string;
        };
        bot?: {
          status?: string;
          available?: boolean;
          message?: string;
        };
      };
    };
    const parsed = (
      rawParsed && typeof rawParsed.data === 'object' && rawParsed.data !== null && 'identities' in rawParsed.data
        ? rawParsed.data
        : rawParsed
    ) as typeof rawParsed;

    const user = parsed.identities?.user;
    const bot = parsed.identities?.bot;
    const userReady = Boolean(
      user &&
        (user.available === true || user.status === 'ready') &&
        user.tokenStatus !== 'expired' &&
        user.tokenStatus !== 'invalid',
    );
    const botReady = Boolean(bot && (bot.available === true || bot.status === 'ready'));
    const identity: 'user' | 'bot' | 'none' = userReady ? 'user' : botReady ? 'bot' : 'none';
    const loggedIn = identity !== 'none';
    const scopeStr = typeof user?.scope === 'string' ? user.scope : '';
    const hasDocReadScope = scopeStr
      ? /docx:document:readonly|docs:document\.content:read/i.test(scopeStr)
      : undefined;
    const hasBaseReadScope = scopeStr
      ? /bitable:app:readonly|bitable:app\b|base:app:read|base:record:retrieve|base:record:read/i.test(scopeStr)
      : undefined;
    const hasSheetsReadScope = scopeStr
      ? /sheets:spreadsheet:readonly|sheets:spreadsheet\b|sheets:spreadsheet\.meta:read/i.test(scopeStr)
      : undefined;

    const rawDiag = [
      rawParsed.error?.message,
      rawParsed.error?.hint,
      parsed.message,
      user?.message,
      bot?.message,
    ]
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .join(' ');
    const looksUnconfigured =
      !loggedIn &&
      (parsed.configured === false ||
        /config init|not configured|no app|missing app|uninitialized/i.test(rawDiag));

    let setupState: FeishuCliSetupState = 'ready';
    let recommendedCommand: string | undefined;
    if (looksUnconfigured) {
      setupState = 'not_configured';
      recommendedCommand = 'lark-cli config init --new';
    } else if (!loggedIn) {
      setupState = 'not_logged_in';
      recommendedCommand = 'lark-cli auth login --recommend';
    } else if (userReady && hasDocReadScope === false) {
      setupState = 'missing_scope';
      recommendedCommand = 'lark-cli auth login --domain docs';
    }

    return {
      installed: true,
      ...(version ? { version } : {}),
      loggedIn,
      identity,
      setupState,
      ...(recommendedCommand ? { recommendedCommand } : {}),
      ...(parsed.brand ? { brand: String(parsed.brand) } : {}),
      ...(userReady && user?.userName ? { userName: String(user.userName) } : {}),
      ...(hasDocReadScope !== undefined ? { hasDocReadScope } : {}),
      ...(hasBaseReadScope !== undefined ? { hasBaseReadScope } : {}),
      ...(hasSheetsReadScope !== undefined ? { hasSheetsReadScope } : {}),
      message: loggedIn
        ? userReady
          ? hasDocReadScope === false
            ? 'Signed in, but missing docs read scope. Run `lark-cli auth login --domain docs`.'
            : `User identity ready${user?.userName ? ` (${user.userName})` : ''}`
          : 'Bot identity ready'
        : looksUnconfigured
          ? 'lark-cli app is not configured. Run `lark-cli config init --new`.'
          : user?.message || bot?.message || 'Not signed in. Run `lark-cli auth login --recommend`.',
    };
  } catch (error) {
    const errMessage = extractErrorOutput(error).message.slice(0, 240);
    const looksUnconfigured = /config init|not configured|no app|missing app|uninitialized/i.test(errMessage);
    return {
      installed: true,
      ...(version ? { version } : {}),
      loggedIn: false,
      identity: 'none',
      setupState: looksUnconfigured ? 'not_configured' : 'not_logged_in',
      recommendedCommand: looksUnconfigured
        ? 'lark-cli config init --new'
        : 'lark-cli auth login --recommend',
      message: errMessage,
    };
  }
}

function extractImageTokensFromContent(
  content: string,
  referenceMap?: Record<string, unknown>,
): string[] {
  const found = new Set<string>();

  const addCandidate = (raw: unknown) => {
    if (typeof raw !== 'string') return;
    const trimmed = raw.trim();
    if (STRICT_MEDIA_TOKEN_RE.test(trimmed)) {
      found.add(trimmed);
    }
  };

  // Check structured reference_map from lark-cli docs +fetch
  if (referenceMap && typeof referenceMap === 'object') {
    for (const [groupKey, groupVal] of Object.entries(referenceMap)) {
      if (!/image|media|img/i.test(groupKey) || !groupVal || typeof groupVal !== 'object') continue;
      for (const entry of Object.values(groupVal as Record<string, unknown>)) {
        if (entry && typeof entry === 'object') {
          const rec = entry as Record<string, unknown>;
          addCandidate(rec.token);
          addCandidate(rec.file_token);
          addCandidate(rec.src);
        }
      }
    }
  }

  // Match residual DocxXML <img token="..."/> or <img src="..."/>
  const imgTagRe = /<img\b[^>]*\b(?:token|src)=["']([A-Za-z0-9][A-Za-z0-9_-]{7,79})["'][^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = imgTagRe.exec(content)) !== null) {
    if (!/^https?:\/\//i.test(match[1])) {
      addCandidate(match[1]);
    }
  }

  return [...found].slice(0, MAX_FEISHU_DOWNLOAD_IMAGES);
}

function normalizeLarkCliMarkdown(rawContent: string): { titleFromTag?: string; markdown: string } {
  let text = rawContent.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  let titleFromTag: string | undefined;

  const titleMatch = text.match(/^\s*<title>([\s\S]*?)<\/title>\s*/i);
  if (titleMatch) {
    titleFromTag = titleMatch[1].replace(/<[^>]+>/g, '').trim() || undefined;
    text = text.slice(titleMatch[0].length);
  }

  return {
    titleFromTag,
    markdown: text.trim(),
  };
}

function formatFeishuCellValue(raw: unknown, depth = 0): string {
  if (raw === null || raw === undefined || depth > 4) return '';
  if (typeof raw === 'string') {
    return raw.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').trim();
  }
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? String(raw) : '';
  }
  if (typeof raw === 'boolean') {
    return raw ? 'true' : 'false';
  }
  if (Array.isArray(raw)) {
    if (raw.length === 0) return '';
    // Feishu Bitable rich-text segment array: [{ type: 'text', text: '...' }, ...]
    const isRichTextSegments = raw.every(
      (item) =>
        item &&
        typeof item === 'object' &&
        !Array.isArray(item) &&
        typeof (item as Record<string, unknown>).text === 'string' &&
        'type' in (item as Record<string, unknown>),
    );
    if (isRichTextSegments) {
      return raw
        .map((item) => String((item as Record<string, unknown>).text ?? ''))
        .join('')
        .replace(/\r\n?/g, '\n')
        .trim();
    }
    const parts = raw
      .map((item) => formatFeishuCellValue(item, depth + 1))
      .filter((s) => s.length > 0);
    return parts.join(', ');
  }
  if (typeof raw === 'object') {
    const rec = raw as Record<string, unknown>;
    if ('value' in rec && rec.value !== undefined) {
      return formatFeishuCellValue(rec.value, depth + 1);
    }
    for (const key of ['text', 'name', 'title', 'label', 'link', 'email']) {
      if (typeof rec[key] === 'string' && rec[key].trim()) {
        return formatFeishuCellValue(rec[key], depth + 1);
      }
    }
    return '';
  }
  return '';
}

const STORYBOARD_COL_TITLE_RE =
  /^(?:镜号|镜头号|镜头|分镜号|分镜|场次|编号|序号|标题|shot(?:\s*(?:id|no|num|#|name|title))?|scene(?:\s*(?:id|no|num|#|name|title))?|title|name|#)$/i;
const STORYBOARD_COL_SCENE_RE =
  /^(?:画面|画面描述|视觉|场景|场景描述|分镜描述|分镜内容|提示词|剧情|内容|visual(?:\s*prompt)?|scene(?:\s*desc(?:ription)?)?|prompt|description|action|storyboard)$/i;
const STORYBOARD_COL_DIALOGUE_RE =
  /^(?:台词|旁白|对白|配音|文案|解说|声音|dialogue|voiceover|narration|script|audio|copy)$/i;
const STORYBOARD_COL_CAMERA_RE =
  /^(?:景别|运镜|镜头语言|机位|角度|camera|framing|shot\s*size|movement)$/i;
const STORYBOARD_COL_LIGHTING_RE =
  /^(?:光影|灯光|氛围|风格|色调|lighting|mood|style|tone)$/i;
const STORYBOARD_COL_DURATION_RE =
  /^(?:时长|秒数|时间|duration|sec(?:onds)?|time)$/i;

function escapeMarkdownTableCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\n+/g, ' ').trim();
}

function dedupeColumnHeaders(rawCols: string[]): string[] {
  const counts = new Map<string, number>();
  const result: string[] = [];
  for (let idx = 0; idx < rawCols.length; idx += 1) {
    const base = String(rawCols[idx] ?? '').trim() || `列${idx + 1}`;
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    if (seen === 0) {
      result.push(base);
    } else {
      let suffix = seen + 1;
      let candidate = `${base} (${suffix})`;
      while (counts.has(candidate)) {
        suffix += 1;
        candidate = `${base} (${suffix})`;
      }
      counts.set(candidate, 1);
      result.push(candidate);
    }
  }
  return result;
}

function createSafeRowObject(): Record<string, unknown> {
  return Object.create(null) as Record<string, unknown>;
}

function columnNumberToA1(colNum: number): string {
  let n = Math.max(1, Math.floor(colNum));
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export function renderFeishuTableToMarkdown(input: {
  kind: 'base' | 'sheets';
  title: string;
  tableName?: string;
  tableId?: string;
  columns: string[];
  rows: Array<Record<string, unknown>>;
  totalRows?: number;
  upstreamTruncated?: boolean;
  upstreamWarnings?: string[];
  availableTables?: Array<{ id: string; name: string }>;
}): {
  title: string;
  markdown: string;
  tablePreview: FeishuTablePreview;
  shotsPreviewCount: number;
  warnings: string[];
} {
  const warnings: string[] = [...(input.upstreamWarnings ?? [])];
  const rawCols = input.columns
    .map((c) => String(c ?? '').trim())
    .filter((c) => c.length > 0);
  const dedupedCols = dedupeColumnHeaders(rawCols);
  const columns = dedupedCols.slice(0, MAX_FEISHU_TABLE_COLS);
  if (dedupedCols.length > MAX_FEISHU_TABLE_COLS) {
    warnings.push(
      `Table has ${dedupedCols.length} columns; truncated to the first ${MAX_FEISHU_TABLE_COLS} columns.`,
    );
  }

  const normalizedRows: Array<Record<string, string>> = [];
  for (const rawRow of input.rows) {
    if (!rawRow || typeof rawRow !== 'object') continue;
    const rowObj = Object.create(null) as Record<string, string>;
    let hasValue = false;
    for (const col of columns) {
      const cell = Object.prototype.hasOwnProperty.call(rawRow, col) ? rawRow[col] : undefined;
      const val = formatFeishuCellValue(cell);
      if (val) hasValue = true;
      rowObj[col] = val;
    }
    if (hasValue) {
      normalizedRows.push(rowObj);
    }
  }

  const totalNonEmpty = Math.max(normalizedRows.length, input.totalRows ?? normalizedRows.length);
  const truncated =
    Boolean(input.upstreamTruncated) ||
    normalizedRows.length > MAX_FEISHU_TABLE_ROWS ||
    totalNonEmpty > MAX_FEISHU_TABLE_ROWS;
  const boundedRows = normalizedRows.slice(0, MAX_FEISHU_TABLE_ROWS);
  if (normalizedRows.length > MAX_FEISHU_TABLE_ROWS || totalNonEmpty > MAX_FEISHU_TABLE_ROWS) {
    warnings.push(
      `Table has ${totalNonEmpty} rows; preview and import are bounded to the first ${MAX_FEISHU_TABLE_ROWS} rows.`,
    );
  }

  if (boundedRows.length === 0 || columns.length === 0) {
    throw new PluginError(
      'FEISHU_EMPTY_DOCUMENT',
      `The Feishu ${input.kind === 'base' ? 'Bitable' : 'Spreadsheet'} returned no readable rows.`,
      422,
    );
  }

  let titleCol: string | undefined;
  let sceneCol: string | undefined;
  let dialogueCol: string | undefined;
  let cameraCol: string | undefined;
  let lightingCol: string | undefined;
  let durationCol: string | undefined;

  for (const col of columns) {
    if (!titleCol && STORYBOARD_COL_TITLE_RE.test(col)) {
      titleCol = col;
    } else if (!sceneCol && STORYBOARD_COL_SCENE_RE.test(col)) {
      sceneCol = col;
    } else if (!dialogueCol && STORYBOARD_COL_DIALOGUE_RE.test(col)) {
      dialogueCol = col;
    } else if (!cameraCol && STORYBOARD_COL_CAMERA_RE.test(col)) {
      cameraCol = col;
    } else if (!lightingCol && STORYBOARD_COL_LIGHTING_RE.test(col)) {
      lightingCol = col;
    } else if (!durationCol && STORYBOARD_COL_DURATION_RE.test(col)) {
      durationCol = col;
    }
  }

  const isStoryboardTable = Boolean(sceneCol || dialogueCol || cameraCol);
  const cleanTitle = input.title.trim() || (input.kind === 'base' ? '飞书多维表格' : '飞书电子表格');
  const cleanTableName = input.tableName?.trim();
  const displayTitle =
    cleanTableName && cleanTableName !== cleanTitle && !cleanTitle.includes(cleanTableName)
      ? `${cleanTitle} · ${cleanTableName}`
      : cleanTitle;
  const kindLabel = input.kind === 'base' ? '飞书多维表格 (Bitable)' : '飞书电子表格 (Sheets)';

  const lines: string[] = [
    `# ${displayTitle}`,
    '',
    `> 来源：${kindLabel} · 共 ${boundedRows.length}${truncated ? `/${totalNonEmpty}` : ''} 行 · 字段：${columns.join(' / ')}`,
    '',
  ];

  if (isStoryboardTable) {
    const mappedCols = new Set(
      [titleCol, sceneCol, dialogueCol, cameraCol, lightingCol, durationCol].filter(Boolean) as string[],
    );
    boundedRows.forEach((row, idx) => {
      const shotNum = idx + 1;
      const rawHeading = titleCol ? row[titleCol] : '';
      const cleanHeading = rawHeading.replace(/\n+/g, ' ').trim();
      const headingSuffix =
        cleanHeading && !new RegExp(`^(?:镜头|分镜|shot|scene|#)?\\s*0*${shotNum}$`, 'i').test(cleanHeading)
          ? ` ${cleanHeading.slice(0, 60)}`
          : '';
      lines.push(`## 镜头 ${shotNum}${headingSuffix}`);
      if (sceneCol && row[sceneCol]) {
        lines.push(`- 场景：${row[sceneCol].replace(/\n+/g, ' ')}`);
      }
      if (cameraCol && row[cameraCol]) {
        lines.push(`- 景别：${row[cameraCol].replace(/\n+/g, ' ')}`);
      }
      if (lightingCol && row[lightingCol]) {
        lines.push(`- 光影：${row[lightingCol].replace(/\n+/g, ' ')}`);
      }
      if (dialogueCol && row[dialogueCol]) {
        lines.push(`- 台词：${row[dialogueCol].replace(/\n+/g, ' ')}`);
      }
      if (durationCol && row[durationCol]) {
        lines.push(`- 时长：${row[durationCol].replace(/\n+/g, ' ')}`);
      }
      for (const col of columns) {
        if (mappedCols.has(col)) continue;
        if (row[col]) {
          lines.push(`- ${col}：${row[col].replace(/\n+/g, ' ')}`);
        }
      }
      lines.push('');
    });
  } else {
    lines.push(`| ${columns.map(escapeMarkdownTableCell).join(' | ')} |`);
    lines.push(`| ${columns.map(() => '---').join(' | ')} |`);
    for (const row of boundedRows) {
      lines.push(`| ${columns.map((col) => escapeMarkdownTableCell(row[col] ?? '')).join(' | ')} |`);
    }
    lines.push('');
  }

  const markdown = lines.join('\n').trim();
  if (markdown.length > MAX_MARKDOWN_CHARS) {
    throw new PluginError(
      'PLUGIN_CONTENT_TOO_LARGE',
      `Feishu table exceeds maximum supported length (${MAX_MARKDOWN_CHARS.toLocaleString()} characters).`,
      413,
    );
  }

  const shotsPreviewCount = parseStructuredShotsFromMarkdown(markdown).length;
  return {
    title: displayTitle.slice(0, 120),
    markdown,
    tablePreview: {
      kind: input.kind,
      ...(input.tableId ? { tableId: input.tableId } : {}),
      ...(cleanTableName ? { tableName: cleanTableName } : {}),
      columns,
      rowCount: boundedRows.length,
      ...(totalNonEmpty !== boundedRows.length ? { totalRows: totalNonEmpty } : {}),
      ...(truncated ? { truncated: true } : {}),
      ...(input.availableTables?.length ? { availableTables: input.availableTables.slice(0, 20) } : {}),
    },
    shotsPreviewCount,
    warnings,
  };
}

async function runLarkCliJsonCommand(
  bin: string,
  args: readonly string[],
  deps: FeishuPluginDeps,
  domainHint: 'docs' | 'base' | 'sheets',
): Promise<Record<string, any>> {
  const runExec = deps.execFile ?? defaultExecFile;
  const childEnv = buildLarkCliEnv(deps);
  let stdout = '';
  try {
    const res = await runExec(bin, args, {
      timeout: CLI_FETCH_TIMEOUT_MS,
      maxBuffer: CLI_MAX_BUFFER_BYTES,
      windowsHide: true,
      env: childEnv,
    });
    stdout = res.stdout;
  } catch (error) {
    const parsedErr = extractErrorOutput(error, {}, domainHint);
    const isTimeout = /timed out|timeout/i.test(parsedErr.message);
    throw new PluginError(
      isTimeout
        ? 'FEISHU_CLI_TIMEOUT'
        : parsedErr.missingScopes?.length
          ? 'FEISHU_CLI_MISSING_SCOPE'
          : parsedErr.isAuth
            ? 'FEISHU_CLI_AUTH_ERROR'
            : 'FEISHU_CLI_FETCH_FAILED',
      `lark-cli failed to read Feishu ${domainHint}: ${parsedErr.message}`,
      isTimeout ? 504 : parsedErr.isAuth ? 401 : 502,
    );
  }

  let payload: Record<string, any>;
  try {
    payload = JSON.parse(stdout) as Record<string, any>;
  } catch {
    throw new PluginError(
      'FEISHU_CLI_INVALID_RESPONSE',
      `lark-cli returned non-JSON output while reading Feishu ${domainHint}.`,
      502,
    );
  }

  if (payload.ok === false) {
    const parsedEnvelope = formatLarkCliErrorEnvelope(stdout, {}, domainHint);
    const errMsg =
      parsedEnvelope?.message ||
      redactFeishuMessage(
        String(payload.error?.message || payload.message || payload.error || 'lark-cli returned an error'),
      );
    throw new PluginError(
      parsedEnvelope?.missingScopes?.length
        ? 'FEISHU_CLI_MISSING_SCOPE'
        : parsedEnvelope?.isAuth
          ? 'FEISHU_CLI_AUTH_ERROR'
          : 'FEISHU_CLI_FETCH_FAILED',
      `lark-cli error: ${errMsg}`,
      parsedEnvelope?.isAuth ? 401 : 502,
    );
  }
  return payload;
}

function extractBaseRecordsMatrix(data: Record<string, any>): {
  columns: string[];
  rows: Array<Record<string, unknown>>;
  totalRows?: number;
} {
  const inner = (data.data && typeof data.data === 'object' ? data.data : data) as Record<string, any>;
  const totalRows =
    typeof inner.total === 'number'
      ? inner.total
      : typeof inner.records_count === 'number'
        ? inner.records_count
        : undefined;

  // Shape 1: inline matrix `{ fields: string[], data: unknown[][] }` (lark-cli base +record-list --json)
  if (Array.isArray(inner.fields) && Array.isArray(inner.data)) {
    const rawColNames = inner.fields.map((f: unknown, idx: number) => {
      if (typeof f === 'string') return f.trim() || `列${idx + 1}`;
      if (f && typeof f === 'object') {
        const rec = f as Record<string, unknown>;
        return String(rec.name ?? rec.field_name ?? rec.field_id ?? `列${idx + 1}`).trim();
      }
      return `列${idx + 1}`;
    });
    const colNames = dedupeColumnHeaders(rawColNames);
    const rows: Array<Record<string, unknown>> = [];
    for (const rawRow of inner.data) {
      if (Array.isArray(rawRow)) {
        const obj = createSafeRowObject();
        colNames.forEach((col, i) => {
          obj[col] = rawRow[i];
        });
        rows.push(obj);
      } else if (rawRow && typeof rawRow === 'object') {
        const rec = rawRow as Record<string, unknown>;
        const fieldsObj =
          rec.fields && typeof rec.fields === 'object' && !Array.isArray(rec.fields)
            ? (rec.fields as Record<string, unknown>)
            : rec;
        rows.push(fieldsObj);
      }
    }
    return { columns: colNames, rows, totalRows };
  }

  // Shape 2: `{ items: [{ record_id, fields }] }` or `{ records: [...] }`
  const rawItems = Array.isArray(inner.items)
    ? inner.items
    : Array.isArray(inner.records)
      ? inner.records
      : [];
  const colOrder: string[] = [];
  const seenCols = new Set<string>();
  const rows: Array<Record<string, unknown>> = [];
  for (const item of rawItems) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const fieldsObj =
      rec.fields && typeof rec.fields === 'object' && !Array.isArray(rec.fields)
        ? (rec.fields as Record<string, unknown>)
        : rec;
    for (const key of Object.keys(fieldsObj)) {
      if (key === 'record_id' || key === 'id') continue;
      if (!seenCols.has(key)) {
        seenCols.add(key);
        colOrder.push(key);
      }
    }
    rows.push(fieldsObj);
  }
  return { columns: colOrder, rows, totalRows };
}

async function fetchFeishuBaseViaCli(
  bin: string,
  parsed: ParsedFeishuDoc,
  deps: FeishuPluginDeps,
  asIdentity?: 'user' | 'bot',
): Promise<FetchedDocumentResult> {
  const idArgs = asIdentity ? ['--as', asIdentity] : [];

  let baseTitle: string | undefined;
  try {
    const baseMeta = await runLarkCliJsonCommand(
      bin,
      ['base', '+base-get', ...idArgs, '--base-token', parsed.token, '--json'],
      deps,
      'base',
    );
    const metaObj = (baseMeta.data?.base ?? baseMeta.data?.app ?? baseMeta.data ?? baseMeta) as Record<string, unknown>;
    if (typeof metaObj.name === 'string' && metaObj.name.trim()) baseTitle = metaObj.name.trim();
    else if (typeof metaObj.title === 'string' && metaObj.title.trim()) baseTitle = metaObj.title.trim();
  } catch {
    // Best-effort title lookup
  }

  const tablesPayload = await runLarkCliJsonCommand(
    bin,
    ['base', '+table-list', ...idArgs, '--base-token', parsed.token, '--json'],
    deps,
    'base',
  );
  const rawTables = Array.isArray(tablesPayload.data?.tables)
    ? tablesPayload.data.tables
    : Array.isArray(tablesPayload.data?.items)
      ? tablesPayload.data.items
      : Array.isArray(tablesPayload.tables)
        ? tablesPayload.tables
        : [];
  const availableTables: Array<{ id: string; name: string }> = rawTables
    .map((entry: unknown) => {
      if (!entry || typeof entry !== 'object') return null;
      const rec = entry as Record<string, unknown>;
      const id = String(rec.table_id ?? rec.id ?? '').trim();
      const name = String(rec.name ?? rec.title ?? id).trim();
      return id ? { id, name: name || id } : null;
    })
    .filter((item: { id: string; name: string } | null): item is { id: string; name: string } => item !== null);

  const selectedTable =
    (parsed.tableId ? availableTables.find((t) => t.id === parsed.tableId) : undefined) ??
    (parsed.tableId ? { id: parsed.tableId, name: parsed.tableId } : undefined) ??
    availableTables[0];

  if (!selectedTable) {
    throw new PluginError(
      'FEISHU_EMPTY_DOCUMENT',
      'The Feishu Bitable contains no accessible tables.',
      422,
    );
  }

  const recordArgs = [
    'base',
    '+record-list',
    ...idArgs,
    '--base-token',
    parsed.token,
    '--table-id',
    selectedTable.id,
    ...(parsed.viewId ? ['--view-id', parsed.viewId] : []),
    '--json',
    '--limit',
    String(Math.min(200, MAX_FEISHU_TABLE_ROWS + 1)),
  ];
  const recordsPayload = await runLarkCliJsonCommand(bin, recordArgs, deps, 'base');
  const { columns, rows, totalRows } = extractBaseRecordsMatrix(recordsPayload);
  const rendered = renderFeishuTableToMarkdown({
    kind: 'base',
    title: baseTitle || selectedTable.name || `飞书多维表格 ${parsed.token.slice(0, 8)}`,
    tableName: selectedTable.name,
    tableId: selectedTable.id,
    columns,
    rows,
    totalRows,
    availableTables,
  });

  return {
    source: 'feishu',
    mode: 'lark-cli',
    apiBase: parsed.brand,
    docType: 'base',
    docToken: parsed.token,
    ...(parsed.canonicalUrl ? { sourceUrl: parsed.canonicalUrl } : {}),
    title: rendered.title,
    markdown: rendered.markdown,
    charCount: rendered.markdown.length,
    lineCount: rendered.markdown.split('\n').length,
    shotsPreviewCount: rendered.shotsPreviewCount,
    tablePreview: rendered.tablePreview,
    ...(rendered.warnings.length > 0 ? { warnings: rendered.warnings } : {}),
  };
}

interface SheetTabMeta {
  id: string;
  name: string;
  hidden?: boolean;
  resourceType?: string;
  rowCount?: number;
  columnCount?: number;
}

function selectPreferredSheetTab(
  availableTables: SheetTabMeta[],
  requestedSheetId?: string,
): SheetTabMeta | undefined {
  if (requestedSheetId) {
    return (
      availableTables.find((s) => s.id === requestedSheetId) ?? {
        id: requestedSheetId,
        name: requestedSheetId,
      }
    );
  }
  const isGridSheet = (s: SheetTabMeta) => !s.resourceType || s.resourceType === 'sheet';
  return (
    availableTables.find((s) => !s.hidden && isGridSheet(s)) ??
    availableTables.find((s) => isGridSheet(s)) ??
    availableTables.find((s) => !s.hidden) ??
    availableTables[0]
  );
}

function extractSheetTableData(payload: Record<string, any>): {
  columns: string[];
  rows: Array<Record<string, unknown>>;
  truncated?: boolean;
  truncationWarning?: string;
} {
  const data = (payload.data && typeof payload.data === 'object' ? payload.data : payload) as Record<string, any>;
  const sheet = Array.isArray(data.sheets) && data.sheets[0] ? (data.sheets[0] as Record<string, any>) : data;

  const truncated = Boolean(sheet.truncated ?? data.truncated);
  const rawWarn =
    typeof sheet.truncation_warning === 'string' && sheet.truncation_warning.trim()
      ? sheet.truncation_warning.trim()
      : typeof data.truncation_warning === 'string' && data.truncation_warning.trim()
        ? data.truncation_warning.trim()
        : undefined;

  const rawCols = Array.isArray(sheet.columns) ? sheet.columns : [];
  const rawColNames: string[] = rawCols.map((col: unknown, idx: number) => {
    if (typeof col === 'string') return col.trim() || `列${idx + 1}`;
    if (col && typeof col === 'object') {
      const rec = col as Record<string, unknown>;
      return String(rec.name ?? rec.title ?? `列${idx + 1}`).trim();
    }
    return `列${idx + 1}`;
  });
  const colNames = dedupeColumnHeaders(rawColNames);

  // Official `lark-cli sheets +table-get --json` returns pandas-split rows in `sheet.data` (unknown[][]);
  // also accept `sheet.rows` and `sheet.values` as defensive fallbacks.
  const rawRows = Array.isArray(sheet.data)
    ? sheet.data
    : Array.isArray(sheet.rows)
      ? sheet.rows
      : Array.isArray(sheet.values)
        ? sheet.values
        : [];

  if (colNames.length > 0) {
    const rows: Array<Record<string, unknown>> = [];
    for (const r of rawRows) {
      if (Array.isArray(r)) {
        const obj = createSafeRowObject();
        colNames.forEach((c, i) => {
          obj[c] = r[i];
        });
        rows.push(obj);
      } else if (r && typeof r === 'object') {
        const obj = createSafeRowObject();
        for (const [k, v] of Object.entries(r as Record<string, unknown>)) {
          obj[k] = v;
        }
        rows.push(obj);
      }
    }
    return {
      columns: colNames,
      rows,
      ...(truncated ? { truncated: true } : {}),
      ...(rawWarn ? { truncationWarning: rawWarn } : {}),
    };
  }

  // Fallback when only 2D matrix `values` is returned: first non-empty row as header
  const matrix = rawRows.filter((r: unknown): r is unknown[] => Array.isArray(r));
  const headerIdx = matrix.findIndex((row) => row.some((cell) => formatFeishuCellValue(cell).length > 0));
  if (headerIdx < 0) return { columns: [], rows: [] };
  const headers = dedupeColumnHeaders(
    matrix[headerIdx].map((cell, i) => formatFeishuCellValue(cell) || `列${i + 1}`),
  );
  const rows = matrix.slice(headerIdx + 1).map((row) => {
    const obj = createSafeRowObject();
    headers.forEach((h, i) => {
      obj[h] = row[i];
    });
    return obj;
  });
  return {
    columns: headers,
    rows,
    ...(truncated ? { truncated: true } : {}),
    ...(rawWarn ? { truncationWarning: rawWarn } : {}),
  };
}

async function fetchFeishuSheetsViaCli(
  bin: string,
  parsed: ParsedFeishuDoc,
  deps: FeishuPluginDeps,
  asIdentity?: 'user' | 'bot',
  fallbackTitle?: string,
): Promise<FetchedDocumentResult> {
  const idArgs = asIdentity ? ['--as', asIdentity] : [];
  const locatorArgs =
    parsed.host && parsed.docType === 'sheets'
      ? ['--url', parsed.cliTarget]
      : ['--spreadsheet-token', parsed.token];

  const wbPayload = await runLarkCliJsonCommand(
    bin,
    ['sheets', '+workbook-info', ...idArgs, ...locatorArgs, '--json'],
    deps,
    'sheets',
  );
  const wbData = (wbPayload.data && typeof wbPayload.data === 'object' ? wbPayload.data : wbPayload) as Record<string, any>;
  const workbookTitle =
    (typeof wbData.title === 'string' && wbData.title.trim()) ||
    (typeof wbData.spreadsheet?.title === 'string' && wbData.spreadsheet.title.trim()) ||
    fallbackTitle ||
    undefined;
  const rawSheets = Array.isArray(wbData.sheets) ? wbData.sheets : [];
  const availableTables: SheetTabMeta[] = [];
  for (const entry of rawSheets) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const id = String(rec.sheet_id ?? rec.sheetId ?? rec.id ?? '').trim();
    if (!id) continue;
    const name = String(rec.title ?? rec.sheet_name ?? rec.name ?? id).trim() || id;
    const resourceType =
      typeof rec.resource_type === 'string' && rec.resource_type.trim()
        ? rec.resource_type.trim().toLowerCase()
        : undefined;
    availableTables.push({
      id,
      name,
      hidden: Boolean(rec.is_hidden ?? rec.hidden),
      ...(resourceType ? { resourceType } : {}),
    });
  }

  const selectedSheet = selectPreferredSheetTab(availableTables, parsed.sheetId);

  if (!selectedSheet) {
    throw new PluginError(
      'FEISHU_EMPTY_DOCUMENT',
      'The Feishu Spreadsheet contains no accessible sheets.',
      422,
    );
  }

  const tablePayload = await runLarkCliJsonCommand(
    bin,
    [
      'sheets',
      '+table-get',
      ...idArgs,
      ...locatorArgs,
      '--sheet-id',
      selectedSheet.id,
      '--max-chars',
      '500000',
      '--json',
    ],
    deps,
    'sheets',
  );
  const { columns, rows, truncated, truncationWarning } = extractSheetTableData(tablePayload);
  const rendered = renderFeishuTableToMarkdown({
    kind: 'sheets',
    title: workbookTitle || selectedSheet.name || `飞书电子表格 ${parsed.token.slice(0, 8)}`,
    tableName: selectedSheet.name,
    tableId: selectedSheet.id,
    columns,
    rows,
    upstreamTruncated: truncated,
    ...(truncationWarning ? { upstreamWarnings: [truncationWarning] } : {}),
    availableTables: availableTables.map(({ id, name }) => ({ id, name })),
  });

  return {
    source: 'feishu',
    mode: 'lark-cli',
    apiBase: parsed.brand,
    docType: 'sheets',
    docToken: parsed.token,
    ...(parsed.canonicalUrl ? { sourceUrl: parsed.canonicalUrl } : {}),
    title: rendered.title,
    markdown: rendered.markdown,
    charCount: rendered.markdown.length,
    lineCount: rendered.markdown.split('\n').length,
    shotsPreviewCount: rendered.shotsPreviewCount,
    tablePreview: rendered.tablePreview,
    ...(rendered.warnings.length > 0 ? { warnings: rendered.warnings } : {}),
  };
}

async function tryResolveWikiNodeViaCli(
  bin: string,
  parsed: ParsedFeishuDoc,
  deps: FeishuPluginDeps,
  asIdentity?: 'user' | 'bot',
): Promise<{ objType: string; objToken: string; title?: string } | null> {
  const idArgs = asIdentity ? ['--as', asIdentity] : [];
  try {
    const res = await runLarkCliJsonCommand(
      bin,
      ['wiki', '+node-get', ...idArgs, '--node-token', parsed.token, '--json'],
      deps,
      'docs',
    );
    const node = (res.data?.node ?? res.data ?? res) as Record<string, unknown>;
    const objType = typeof node.obj_type === 'string' ? node.obj_type.trim().toLowerCase() : '';
    const objToken = typeof node.obj_token === 'string' ? node.obj_token.trim() : '';
    const title = typeof node.title === 'string' && node.title.trim() ? node.title.trim() : undefined;
    if (!objType || !STRICT_DOC_TOKEN_RE.test(objToken)) return null;
    return { objType, objToken, title };
  } catch {
    return null;
  }
}

export async function fetchFeishuDocViaCli(
  parsed: ParsedFeishuDoc,
  deps: FeishuPluginDeps = {},
  opts?: { asIdentity?: 'user' | 'bot' },
): Promise<FetchedDocumentResult> {
  const env = deps.env ?? process.env;
  const bin = deps.findLarkCli ? await deps.findLarkCli() : await findLarkCliBinary(env);
  if (!bin) {
    throw new PluginError(
      'FEISHU_CLI_NOT_INSTALLED',
      'lark-cli is not installed on this machine. Run `npx @larksuite/cli@latest install` or configure Feishu OpenAPI credentials.',
      400,
    );
  }

  if (parsed.docType === 'base') {
    return fetchFeishuBaseViaCli(bin, parsed, deps, opts?.asIdentity);
  }
  if (parsed.docType === 'sheets') {
    return fetchFeishuSheetsViaCli(bin, parsed, deps, opts?.asIdentity);
  }

  // If a /wiki/ URL explicitly carries ?table=/view=/sheet= params, resolve wiki node type first.
  if (parsed.docType === 'wiki' && (parsed.tableId || parsed.viewId || parsed.sheetId)) {
    const resolvedWiki = await tryResolveWikiNodeViaCli(bin, parsed, deps, opts?.asIdentity);
    if (resolvedWiki?.objType === 'bitable') {
      return fetchFeishuBaseViaCli(
        bin,
        { ...parsed, docType: 'base', token: resolvedWiki.objToken },
        deps,
        opts?.asIdentity,
      );
    }
    if (resolvedWiki?.objType === 'sheet') {
      return fetchFeishuSheetsViaCli(
        bin,
        { ...parsed, docType: 'sheets', token: resolvedWiki.objToken },
        deps,
        opts?.asIdentity,
        resolvedWiki.title,
      );
    }
  }

  const runExec = deps.execFile ?? defaultExecFile;
  const childEnv = buildLarkCliEnv(deps);
  const fetchArgs = [
    'docs',
    '+fetch',
    ...(opts?.asIdentity ? ['--as', opts.asIdentity] : []),
    '--doc',
    parsed.cliTarget,
    '--doc-format',
    'markdown',
    '--detail',
    'simple',
  ];
  let stdout = '';
  let cliFetchError: PluginError | null = null;
  try {
    const res = await runExec(bin, fetchArgs, {
      timeout: CLI_FETCH_TIMEOUT_MS,
      maxBuffer: CLI_MAX_BUFFER_BYTES,
      windowsHide: true,
      env: childEnv,
    });
    stdout = res.stdout;
  } catch (error) {
    const parsedErr = extractErrorOutput(error);
    const isTimeout = /timed out|timeout/i.test(parsedErr.message);
    cliFetchError = new PluginError(
      isTimeout
        ? 'FEISHU_CLI_TIMEOUT'
        : parsedErr.missingScopes?.length
          ? 'FEISHU_CLI_MISSING_SCOPE'
          : parsedErr.isAuth
            ? 'FEISHU_CLI_AUTH_ERROR'
            : 'FEISHU_CLI_FETCH_FAILED',
      `lark-cli failed to fetch document: ${parsedErr.message}`,
      isTimeout ? 504 : parsedErr.isAuth ? 401 : 502,
    );
  }

  if (cliFetchError) {
    // When a /wiki/ node hosts a Bitable or Spreadsheet, `docs +fetch` fails; probe `wiki +node-get` and route cleanly.
    if (
      parsed.docType === 'wiki' &&
      cliFetchError.code === 'FEISHU_CLI_FETCH_FAILED'
    ) {
      const resolvedWiki = await tryResolveWikiNodeViaCli(bin, parsed, deps, opts?.asIdentity);
      if (resolvedWiki?.objType === 'bitable') {
        return fetchFeishuBaseViaCli(
          bin,
          { ...parsed, docType: 'base', token: resolvedWiki.objToken },
          deps,
          opts?.asIdentity,
        );
      }
      if (resolvedWiki?.objType === 'sheet') {
        return fetchFeishuSheetsViaCli(
          bin,
          { ...parsed, docType: 'sheets', token: resolvedWiki.objToken },
          deps,
          opts?.asIdentity,
          resolvedWiki.title,
        );
      }
    }
    throw cliFetchError;
  }

  let payload: Record<string, any>;
  try {
    payload = JSON.parse(stdout) as Record<string, any>;
  } catch {
    throw new PluginError(
      'FEISHU_CLI_INVALID_RESPONSE',
      'lark-cli returned non-JSON output while reading the document.',
      502,
    );
  }

  if (payload.ok === false) {
    const parsedEnvelope = formatLarkCliErrorEnvelope(stdout);
    const errCode = parsedEnvelope?.missingScopes?.length
      ? 'FEISHU_CLI_MISSING_SCOPE'
      : parsedEnvelope?.isAuth
        ? 'FEISHU_CLI_AUTH_ERROR'
        : 'FEISHU_CLI_FETCH_FAILED';
    if (parsed.docType === 'wiki' && errCode === 'FEISHU_CLI_FETCH_FAILED') {
      const resolvedWiki = await tryResolveWikiNodeViaCli(bin, parsed, deps, opts?.asIdentity);
      if (resolvedWiki?.objType === 'bitable') {
        return fetchFeishuBaseViaCli(
          bin,
          { ...parsed, docType: 'base', token: resolvedWiki.objToken },
          deps,
          opts?.asIdentity,
        );
      }
      if (resolvedWiki?.objType === 'sheet') {
        return fetchFeishuSheetsViaCli(
          bin,
          { ...parsed, docType: 'sheets', token: resolvedWiki.objToken },
          deps,
          opts?.asIdentity,
          resolvedWiki.title,
        );
      }
    }
    const errMsg =
      parsedEnvelope?.message ||
      redactFeishuMessage(
        String(payload.error?.message || payload.message || payload.error || 'lark-cli returned an error'),
      );
    throw new PluginError(
      errCode,
      `lark-cli error: ${errMsg}`,
      parsedEnvelope?.isAuth ? 401 : 502,
    );
  }

  const doc = (payload.data?.document ?? payload.data ?? payload) as Record<string, unknown>;
  const rawContent =
    typeof doc.content === 'string'
      ? doc.content
      : typeof doc.markdown === 'string'
        ? doc.markdown
        : '';

  const { titleFromTag, markdown } = normalizeLarkCliMarkdown(rawContent);
  if (!markdown) {
    throw new PluginError(
      'FEISHU_EMPTY_DOCUMENT',
      'The Feishu document returned empty content.',
      422,
    );
  }
  if (markdown.length > MAX_MARKDOWN_CHARS) {
    throw new PluginError(
      'PLUGIN_CONTENT_TOO_LARGE',
      `Feishu document exceeds maximum supported length (${MAX_MARKDOWN_CHARS.toLocaleString()} characters).`,
      413,
    );
  }

  const explicitTitle =
    (typeof doc.title === 'string' && doc.title.trim()) ||
    titleFromTag ||
    undefined;
  const title = extractTitleFromMarkdown(markdown, {
    explicitTitle,
    fallback: `飞书文档 ${parsed.token.slice(0, 8)}`,
  });

  const referenceMap =
    doc.reference_map && typeof doc.reference_map === 'object'
      ? (doc.reference_map as Record<string, unknown>)
      : undefined;
  const imageTokens = extractImageTokensFromContent(rawContent, referenceMap);
  const warnings: string[] = [];
  if (typeof doc.tips === 'string' && doc.tips.trim()) {
    warnings.push(doc.tips.trim().slice(0, 300));
  }

  return {
    source: 'feishu',
    mode: 'lark-cli',
    apiBase: parsed.brand,
    docType: parsed.docType,
    docToken: typeof doc.document_id === 'string' && doc.document_id.trim() ? doc.document_id.trim() : parsed.token,
    ...(parsed.canonicalUrl ? { sourceUrl: parsed.canonicalUrl } : {}),
    title,
    markdown,
    ...(typeof doc.revision_id === 'number' ? { revisionId: doc.revision_id } : {}),
    charCount: markdown.length,
    lineCount: markdown.split('\n').length,
    shotsPreviewCount: parseStructuredShotsFromMarkdown(markdown).length,
    ...(imageTokens.length > 0 ? { imageTokens } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

// ==================== MODE B: FEISHU OPENAPI ====================

async function fetchJsonStrict(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  extraSecrets: Record<string, string | undefined>,
): Promise<Record<string, any>> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const isTimeout = /timeout|abort/i.test(msg);
    throw new PluginError(
      isTimeout ? 'FEISHU_OPENAPI_TIMEOUT' : 'FEISHU_OPENAPI_NETWORK_ERROR',
      redactFeishuMessage(`Feishu OpenAPI request failed: ${msg}`, extraSecrets),
      isTimeout ? 504 : 502,
    );
  }

  const rawText = await res.text();
  let parsed: Record<string, any>;
  try {
    parsed = rawText ? (JSON.parse(rawText) as Record<string, any>) : {};
  } catch {
    throw new PluginError(
      'FEISHU_OPENAPI_INVALID_RESPONSE',
      redactFeishuMessage(`Feishu OpenAPI returned HTTP ${res.status} with non-JSON body.`, extraSecrets),
      502,
    );
  }

  if (!res.ok || (typeof parsed.code === 'number' && parsed.code !== 0)) {
    const apiMsg = redactFeishuMessage(
      String(parsed.msg || parsed.message || `HTTP ${res.status}`),
      extraSecrets,
    );
    const status = res.status === 401 || res.status === 403 ? res.status : 502;
    throw new PluginError(
      res.status === 401 || res.status === 403 ? 'FEISHU_OPENAPI_AUTH_ERROR' : 'FEISHU_OPENAPI_ERROR',
      `Feishu OpenAPI error${parsed.code ? ` (${parsed.code})` : ''}: ${apiMsg}`,
      status,
    );
  }

  return parsed;
}

export async function acquireFeishuTenantToken(
  creds: { appId: string; appSecret: string; apiBase: FeishuApiBase },
  deps: FeishuPluginDeps = {},
): Promise<string> {
  const fetchImpl = deps.fetch ?? fetch;
  const origin = resolveFeishuApiOrigin(creds.apiBase, deps);
  const secrets = { FEISHU_APP_SECRET: creds.appSecret };

  const json = await fetchJsonStrict(
    fetchImpl,
    `${origin}/open-apis/auth/v3/tenant_access_token/internal`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        app_id: creds.appId,
        app_secret: creds.appSecret,
      }),
    },
    secrets,
  );

  const token = typeof json.tenant_access_token === 'string' ? json.tenant_access_token.trim() : '';
  if (!token) {
    throw new PluginError(
      'FEISHU_OPENAPI_AUTH_ERROR',
      'Feishu OpenAPI did not return a tenant_access_token.',
      401,
    );
  }
  return token;
}

export async function verifyFeishuOpenApiCredentials(
  creds: FeishuOpenApiCredentials,
  deps: FeishuPluginDeps = {},
): Promise<FeishuOpenApiStatus> {
  const baseStatus: FeishuOpenApiStatus = {
    configured: Boolean(creds.appId && creds.appSecret),
    ...(creds.appId ? { appId: creds.appId } : {}),
    hasAppSecret: Boolean(creds.appSecret),
    ...(creds.appSecretPreview ? { appSecretPreview: creds.appSecretPreview } : {}),
    apiBase: creds.apiBase,
    source: creds.source,
  };

  if (!creds.appId || !creds.appSecret) {
    return baseStatus;
  }

  try {
    await acquireFeishuTenantToken(
      { appId: creds.appId, appSecret: creds.appSecret, apiBase: creds.apiBase },
      deps,
    );
    return {
      ...baseStatus,
      verified: true,
    };
  } catch (error) {
    return {
      ...baseStatus,
      verified: false,
      error: redactFeishuMessage(
        error instanceof Error ? error.message : String(error),
        { FEISHU_APP_SECRET: creds.appSecret },
      ),
    };
  }
}

interface DocxTextElement {
  text_run?: {
    content?: string;
    text_element_style?: {
      bold?: boolean;
      italic?: boolean;
      inline_code?: boolean;
      strikethrough?: boolean;
      link?: { url?: string };
    };
  };
  mention_doc?: { title?: string };
  equation?: { content?: string };
}

function renderTextElements(elements: DocxTextElement[] | undefined): string {
  if (!Array.isArray(elements)) return '';
  return elements
    .map((el) => {
      if (el.text_run) {
        let text = String(el.text_run.content ?? '');
        const style = el.text_run.text_element_style;
        if (text && style?.inline_code) text = `\`${text}\``;
        if (text && style?.bold) text = `**${text}**`;
        if (text && style?.italic) text = `*${text}*`;
        if (text && style?.strikethrough) text = `~~${text}~~`;
        return text;
      }
      if (el.mention_doc?.title) return el.mention_doc.title;
      if (el.equation?.content) return el.equation.content;
      return '';
    })
    .join('');
}

function renderDocxBlocksToMarkdown(blocks: Array<Record<string, any>>): {
  title?: string;
  markdown: string;
  imageTokens: string[];
} {
  let pageTitle: string | undefined;
  const lines: string[] = [];
  const imageTokens: string[] = [];

  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue;
    const type = Number(block.block_type);

    if (type === 1 && block.page) {
      const t = renderTextElements(block.page.elements).trim();
      if (t) pageTitle = t;
      continue;
    }
    if (type === 2 && block.text) {
      const txt = renderTextElements(block.text.elements).trim();
      if (txt) lines.push(txt, '');
      continue;
    }
    if (type >= 3 && type <= 11) {
      const level = Math.min(6, type - 2);
      const key = `heading${type - 2}`;
      const heading = block[key];
      const txt = renderTextElements(heading?.elements).trim();
      if (txt) lines.push(`${'#'.repeat(level)} ${txt}`, '');
      continue;
    }
    if (type === 12 && block.bullet) {
      const txt = renderTextElements(block.bullet.elements).trim();
      if (txt) lines.push(`- ${txt}`);
      continue;
    }
    if (type === 13 && block.ordered) {
      const txt = renderTextElements(block.ordered.elements).trim();
      if (txt) lines.push(`1. ${txt}`);
      continue;
    }
    if (type === 14 && block.code) {
      const txt = renderTextElements(block.code.elements);
      if (txt.trim()) {
        lines.push('```', txt, '```', '');
      }
      continue;
    }
    if (type === 15 && block.quote) {
      const txt = renderTextElements(block.quote.elements).trim();
      if (txt) lines.push(`> ${txt}`, '');
      continue;
    }
    if (type === 17 && block.todo) {
      const checked = block.todo.style?.done ? 'x' : ' ';
      const txt = renderTextElements(block.todo.elements).trim();
      if (txt) lines.push(`- [${checked}] ${txt}`);
      continue;
    }
    if (type === 22) {
      lines.push('---', '');
      continue;
    }
    if (type === 27 && block.image?.token) {
      const token = String(block.image.token).trim();
      if (STRICT_MEDIA_TOKEN_RE.test(token) && imageTokens.length < MAX_FEISHU_DOWNLOAD_IMAGES) {
        imageTokens.push(token);
      }
      continue;
    }
  }

  return {
    title: pageTitle,
    markdown: lines.join('\n').replace(/\n{3,}/g, '\n\n').trim(),
    imageTokens,
  };
}

async function fetchFeishuBaseViaOpenApi(opts: {
  fetchImpl: typeof fetch;
  origin: string;
  apiBase: FeishuApiBase;
  authHeaders: Record<string, string>;
  secrets: Record<string, string | undefined>;
  appToken: string;
  tableId?: string;
  viewId?: string;
  sourceUrl?: string;
  fallbackTitle?: string;
}): Promise<FetchedDocumentResult> {
  const { fetchImpl, origin, apiBase, authHeaders, secrets, appToken } = opts;

  let baseTitle = opts.fallbackTitle;
  try {
    const appJson = await fetchJsonStrict(
      fetchImpl,
      `${origin}/open-apis/bitable/v1/apps/${encodeURIComponent(appToken)}`,
      { method: 'GET', headers: authHeaders },
      secrets,
    );
    const name = appJson.data?.app?.name;
    if (typeof name === 'string' && name.trim()) baseTitle = name.trim();
  } catch {
    // Best-effort base name lookup
  }

  const tablesJson = await fetchJsonStrict(
    fetchImpl,
    `${origin}/open-apis/bitable/v1/apps/${encodeURIComponent(appToken)}/tables?page_size=100`,
    { method: 'GET', headers: authHeaders },
    secrets,
  );
  const rawTables = Array.isArray(tablesJson.data?.items) ? tablesJson.data.items : [];
  const availableTables: Array<{ id: string; name: string }> = rawTables
    .map((entry: unknown) => {
      if (!entry || typeof entry !== 'object') return null;
      const rec = entry as Record<string, unknown>;
      const id = String(rec.table_id ?? '').trim();
      const name = String(rec.name ?? id).trim();
      return id ? { id, name: name || id } : null;
    })
    .filter((item: { id: string; name: string } | null): item is { id: string; name: string } => item !== null);

  const selectedTable =
    (opts.tableId ? availableTables.find((t) => t.id === opts.tableId) : undefined) ??
    (opts.tableId ? { id: opts.tableId, name: opts.tableId } : undefined) ??
    availableTables[0];
  if (!selectedTable) {
    throw new PluginError('FEISHU_EMPTY_DOCUMENT', 'The Feishu Bitable contains no accessible tables.', 422);
  }

  const qs = new URLSearchParams({
    page_size: String(Math.min(200, MAX_FEISHU_TABLE_ROWS + 1)),
  });
  if (opts.viewId) qs.set('view_id', opts.viewId);
  const recordsJson = await fetchJsonStrict(
    fetchImpl,
    `${origin}/open-apis/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(selectedTable.id)}/records?${qs.toString()}`,
    { method: 'GET', headers: authHeaders },
    secrets,
  );
  const { columns, rows, totalRows } = extractBaseRecordsMatrix(recordsJson);
  const rendered = renderFeishuTableToMarkdown({
    kind: 'base',
    title: baseTitle || selectedTable.name || `飞书多维表格 ${appToken.slice(0, 8)}`,
    tableName: selectedTable.name,
    tableId: selectedTable.id,
    columns,
    rows,
    totalRows,
    availableTables,
  });

  return {
    source: 'feishu',
    mode: 'openapi',
    apiBase,
    docType: 'base',
    docToken: appToken,
    ...(opts.sourceUrl ? { sourceUrl: opts.sourceUrl } : {}),
    title: rendered.title,
    markdown: rendered.markdown,
    charCount: rendered.markdown.length,
    lineCount: rendered.markdown.split('\n').length,
    shotsPreviewCount: rendered.shotsPreviewCount,
    tablePreview: rendered.tablePreview,
    ...(rendered.warnings.length > 0 ? { warnings: rendered.warnings } : {}),
  };
}

async function fetchFeishuSheetsViaOpenApi(opts: {
  fetchImpl: typeof fetch;
  origin: string;
  apiBase: FeishuApiBase;
  authHeaders: Record<string, string>;
  secrets: Record<string, string | undefined>;
  spreadsheetToken: string;
  sheetId?: string;
  sourceUrl?: string;
  fallbackTitle?: string;
}): Promise<FetchedDocumentResult> {
  const { fetchImpl, origin, apiBase, authHeaders, secrets, spreadsheetToken } = opts;

  let workbookTitle = opts.fallbackTitle;
  try {
    const metaJson = await fetchJsonStrict(
      fetchImpl,
      `${origin}/open-apis/sheets/v3/spreadsheets/${encodeURIComponent(spreadsheetToken)}`,
      { method: 'GET', headers: authHeaders },
      secrets,
    );
    const t = metaJson.data?.spreadsheet?.title;
    if (typeof t === 'string' && t.trim()) workbookTitle = t.trim();
  } catch {
    // Best-effort workbook title lookup
  }

  const sheetsJson = await fetchJsonStrict(
    fetchImpl,
    `${origin}/open-apis/sheets/v3/spreadsheets/${encodeURIComponent(spreadsheetToken)}/sheets/query`,
    { method: 'GET', headers: authHeaders },
    secrets,
  );
  const rawSheets = Array.isArray(sheetsJson.data?.sheets) ? sheetsJson.data.sheets : [];
  const availableTables: SheetTabMeta[] = [];
  for (const entry of rawSheets) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const id = String(rec.sheet_id ?? '').trim();
    if (!id) continue;
    const name = String(rec.title ?? rec.sheet_name ?? id).trim() || id;
    const resourceType =
      typeof rec.resource_type === 'string' && rec.resource_type.trim()
        ? rec.resource_type.trim().toLowerCase()
        : undefined;
    const gp = rec.grid_properties && typeof rec.grid_properties === 'object'
      ? (rec.grid_properties as Record<string, unknown>)
      : undefined;
    const rowCount = typeof gp?.row_count === 'number' && gp.row_count > 0 ? gp.row_count : undefined;
    const columnCount = typeof gp?.column_count === 'number' && gp.column_count > 0 ? gp.column_count : undefined;
    availableTables.push({
      id,
      name,
      hidden: Boolean(rec.is_hidden ?? rec.hidden),
      ...(resourceType ? { resourceType } : {}),
      ...(rowCount ? { rowCount } : {}),
      ...(columnCount ? { columnCount } : {}),
    });
  }

  const selectedSheet = selectPreferredSheetTab(availableTables, opts.sheetId);
  if (!selectedSheet) {
    throw new PluginError('FEISHU_EMPTY_DOCUMENT', 'The Feishu Spreadsheet contains no accessible sheets.', 422);
  }

  // Bound the A1 range so huge spreadsheets do not exceed Feishu's 10MB cell payload limit.
  const boundedCols = selectedSheet.columnCount
    ? Math.min(selectedSheet.columnCount, MAX_FEISHU_TABLE_COLS + 1)
    : MAX_FEISHU_TABLE_COLS + 1;
  const boundedRows = selectedSheet.rowCount
    ? Math.min(selectedSheet.rowCount, MAX_FEISHU_TABLE_ROWS + 20)
    : MAX_FEISHU_TABLE_ROWS + 20;
  const rangeExpr = `${selectedSheet.id}!A1:${columnNumberToA1(boundedCols)}${boundedRows}`;

  const valuesJson = await fetchJsonStrict(
    fetchImpl,
    `${origin}/open-apis/sheets/v2/spreadsheets/${encodeURIComponent(spreadsheetToken)}/values/${encodeURIComponent(rangeExpr)}?valueRenderOption=ToString&dateTimeRenderOption=FormattedString`,
    { method: 'GET', headers: authHeaders },
    secrets,
  );
  const rawValues = Array.isArray(valuesJson.data?.valueRange?.values)
    ? (valuesJson.data.valueRange.values as unknown[])
    : [];
  const { columns, rows } = extractSheetTableData({ values: rawValues });
  const rowTruncatedByGrid =
    typeof selectedSheet.rowCount === 'number' && selectedSheet.rowCount > boundedRows;
  const rendered = renderFeishuTableToMarkdown({
    kind: 'sheets',
    title: workbookTitle || selectedSheet.name || `飞书电子表格 ${spreadsheetToken.slice(0, 8)}`,
    tableName: selectedSheet.name,
    tableId: selectedSheet.id,
    columns,
    rows,
    ...(rowTruncatedByGrid ? { totalRows: selectedSheet.rowCount, upstreamTruncated: true } : {}),
    availableTables: availableTables.map(({ id, name }) => ({ id, name })),
  });

  return {
    source: 'feishu',
    mode: 'openapi',
    apiBase,
    docType: 'sheets',
    docToken: spreadsheetToken,
    ...(opts.sourceUrl ? { sourceUrl: opts.sourceUrl } : {}),
    title: rendered.title,
    markdown: rendered.markdown,
    charCount: rendered.markdown.length,
    lineCount: rendered.markdown.split('\n').length,
    shotsPreviewCount: rendered.shotsPreviewCount,
    tablePreview: rendered.tablePreview,
    ...(rendered.warnings.length > 0 ? { warnings: rendered.warnings } : {}),
  };
}

export async function fetchFeishuDocViaOpenApi(
  parsed: ParsedFeishuDoc,
  creds: FeishuOpenApiCredentials,
  deps: FeishuPluginDeps = {},
): Promise<FetchedDocumentResult> {
  if (!creds.appId || !creds.appSecret) {
    throw new PluginError(
      'FEISHU_OPENAPI_NOT_CONFIGURED',
      'Feishu OpenAPI App ID and App Secret are not configured.',
      400,
    );
  }

  const fetchImpl = deps.fetch ?? fetch;
  const apiBase: FeishuApiBase = parsed.host ? parsed.brand : creds.apiBase;
  const origin = resolveFeishuApiOrigin(apiBase, deps);
  const tenantToken = await acquireFeishuTenantToken(
    { appId: creds.appId, appSecret: creds.appSecret, apiBase },
    deps,
  );
  const secrets = {
    FEISHU_APP_SECRET: creds.appSecret,
    FEISHU_TENANT_TOKEN: tenantToken,
  };
  const authHeaders = {
    Authorization: `Bearer ${tenantToken}`,
    Accept: 'application/json',
  };

  if (parsed.docType === 'base') {
    return fetchFeishuBaseViaOpenApi({
      fetchImpl,
      origin,
      apiBase,
      authHeaders,
      secrets,
      appToken: parsed.token,
      tableId: parsed.tableId,
      viewId: parsed.viewId,
      sourceUrl: parsed.canonicalUrl,
    });
  }
  if (parsed.docType === 'sheets') {
    return fetchFeishuSheetsViaOpenApi({
      fetchImpl,
      origin,
      apiBase,
      authHeaders,
      secrets,
      spreadsheetToken: parsed.token,
      sheetId: parsed.sheetId,
      sourceUrl: parsed.canonicalUrl,
    });
  }

  let documentId = parsed.token;
  let wikiTitle: string | undefined;

  if (parsed.docType === 'wiki') {
    const nodeJson = await fetchJsonStrict(
      fetchImpl,
      `${origin}/open-apis/wiki/v2/spaces/get_node?token=${encodeURIComponent(parsed.token)}`,
      { method: 'GET', headers: authHeaders },
      secrets,
    );
    const node = nodeJson.data?.node as Record<string, unknown> | undefined;
    const objType = typeof node?.obj_type === 'string' ? node.obj_type : '';
    const objToken = typeof node?.obj_token === 'string' ? node.obj_token.trim() : '';
    const nodeTitle = typeof node?.title === 'string' && node.title.trim() ? node.title.trim() : undefined;
    if (objType !== 'docx' && objType !== 'bitable' && objType !== 'sheet') {
      throw new PluginError(
        'FEISHU_UNSUPPORTED_WIKI_NODE',
        `Wiki node "${parsed.token}" points to "${objType || 'unknown'}", not a supported docx, bitable, or sheet resource.`,
        400,
      );
    }
    if (!STRICT_DOC_TOKEN_RE.test(objToken)) {
      throw new PluginError(
        'FEISHU_OPENAPI_INVALID_RESPONSE',
        'Wiki node returned an invalid document token.',
        502,
      );
    }
    if (objType === 'bitable') {
      return fetchFeishuBaseViaOpenApi({
        fetchImpl,
        origin,
        apiBase,
        authHeaders,
        secrets,
        appToken: objToken,
        tableId: parsed.tableId,
        viewId: parsed.viewId,
        sourceUrl: parsed.canonicalUrl,
        fallbackTitle: nodeTitle,
      });
    }
    if (objType === 'sheet') {
      return fetchFeishuSheetsViaOpenApi({
        fetchImpl,
        origin,
        apiBase,
        authHeaders,
        secrets,
        spreadsheetToken: objToken,
        sheetId: parsed.sheetId,
        sourceUrl: parsed.canonicalUrl,
        fallbackTitle: nodeTitle,
      });
    }
    documentId = objToken;
    wikiTitle = nodeTitle;
  }

  // Fetch document metadata (title & revision)
  let docTitle: string | undefined = wikiTitle;
  let revisionId: number | undefined;
  try {
    const metaJson = await fetchJsonStrict(
      fetchImpl,
      `${origin}/open-apis/docx/v1/documents/${encodeURIComponent(documentId)}`,
      { method: 'GET', headers: authHeaders },
      secrets,
    );
    const metaDoc = metaJson.data?.document as Record<string, unknown> | undefined;
    if (typeof metaDoc?.title === 'string' && metaDoc.title.trim()) {
      docTitle = metaDoc.title.trim();
    }
    if (typeof metaDoc?.revision_id === 'number') {
      revisionId = metaDoc.revision_id;
    }
  } catch {
    // Metadata fetch is best-effort; continue to content fetch
  }

  let markdown = '';
  let imageTokens: string[] = [];
  const warnings: string[] = [];

  // Prefer structured blocks endpoint for clean Markdown & image token discovery
  try {
    const allBlocks: Array<Record<string, any>> = [];
    let pageToken: string | undefined;
    for (let page = 0; page < MAX_OPENAPI_PAGES; page += 1) {
      const qs = new URLSearchParams({ page_size: '500' });
      if (pageToken) qs.set('page_token', pageToken);
      const blocksJson = await fetchJsonStrict(
        fetchImpl,
        `${origin}/open-apis/docx/v1/documents/${encodeURIComponent(documentId)}/blocks?${qs.toString()}`,
        { method: 'GET', headers: authHeaders },
        secrets,
      );
      const items = Array.isArray(blocksJson.data?.items)
        ? (blocksJson.data.items as Array<Record<string, any>>)
        : [];
      allBlocks.push(...items);
      if (blocksJson.data?.has_more && typeof blocksJson.data?.page_token === 'string') {
        pageToken = blocksJson.data.page_token;
      } else {
        break;
      }
    }
    const rendered = renderDocxBlocksToMarkdown(allBlocks);
    if (!docTitle && rendered.title) docTitle = rendered.title;
    markdown = rendered.markdown;
    imageTokens = rendered.imageTokens;
  } catch {
    // Fall back to raw_content endpoint below
  }

  if (!markdown) {
    const rawJson = await fetchJsonStrict(
      fetchImpl,
      `${origin}/open-apis/docx/v1/documents/${encodeURIComponent(documentId)}/raw_content`,
      { method: 'GET', headers: authHeaders },
      secrets,
    );
    markdown = typeof rawJson.data?.content === 'string' ? rawJson.data.content.trim() : '';
  }

  if (!markdown) {
    throw new PluginError(
      'FEISHU_EMPTY_DOCUMENT',
      'The Feishu document returned empty content.',
      422,
    );
  }
  if (markdown.length > MAX_MARKDOWN_CHARS) {
    throw new PluginError(
      'PLUGIN_CONTENT_TOO_LARGE',
      `Feishu document exceeds maximum supported length (${MAX_MARKDOWN_CHARS.toLocaleString()} characters).`,
      413,
    );
  }

  const title = extractTitleFromMarkdown(markdown, {
    explicitTitle: docTitle,
    fallback: `飞书文档 ${documentId.slice(0, 8)}`,
  });

  return {
    source: 'feishu',
    mode: 'openapi',
    apiBase,
    docType: parsed.docType === 'unknown' ? 'docx' : parsed.docType,
    docToken: documentId,
    ...(parsed.canonicalUrl ? { sourceUrl: parsed.canonicalUrl } : {}),
    title,
    markdown,
    ...(revisionId !== undefined ? { revisionId } : {}),
    charCount: markdown.length,
    lineCount: markdown.split('\n').length,
    shotsPreviewCount: parseStructuredShotsFromMarkdown(markdown).length,
    ...(imageTokens.length > 0 ? { imageTokens } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

// ==================== DUAL-MODE ORCHESTRATOR ====================

export async function checkFeishuReadiness(
  creds: FeishuOpenApiCredentials,
  opts: { verifyOpenApi?: boolean } = {},
  deps: FeishuPluginDeps = {},
): Promise<FeishuCheckResult> {
  const larkCli = await checkLarkCliStatus(deps);
  const openApi = opts.verifyOpenApi
    ? await verifyFeishuOpenApiCredentials(creds, deps)
    : {
        configured: Boolean(creds.appId && creds.appSecret),
        ...(creds.appId ? { appId: creds.appId } : {}),
        hasAppSecret: Boolean(creds.appSecret),
        ...(creds.appSecretPreview ? { appSecretPreview: creds.appSecretPreview } : {}),
        apiBase: creds.apiBase,
        source: creds.source,
      };

  const cliReady =
    larkCli.installed && larkCli.loggedIn && larkCli.setupState !== 'missing_scope';
  const openApiReady = openApi.configured && openApi.verified !== false;
  let recommendedMode: 'lark-cli' | 'openapi' | 'none' = 'none';
  if (creds.preferredMode === 'openapi') {
    recommendedMode = openApiReady ? 'openapi' : cliReady ? 'lark-cli' : 'none';
  } else if (creds.preferredMode === 'lark-cli') {
    recommendedMode = cliReady ? 'lark-cli' : openApiReady ? 'openapi' : 'none';
  } else {
    recommendedMode = cliReady ? 'lark-cli' : openApiReady ? 'openapi' : 'none';
  }

  return {
    ok: cliReady || openApiReady,
    recommendedMode,
    preferredMode: creds.preferredMode,
    larkCli,
    openApi,
    checkedAt: new Date().toISOString(),
  };
}

export async function fetchFeishuDocument(
  rawDocUrl: string,
  creds: FeishuOpenApiCredentials,
  opts: { mode?: FeishuAuthMode } = {},
  deps: FeishuPluginDeps = {},
): Promise<FetchedDocumentResult> {
  const parsed = parseFeishuDocInput(rawDocUrl);
  const mode = opts.mode ?? creds.preferredMode ?? 'auto';

  if (mode === 'lark-cli') {
    const cliStatus = await checkLarkCliStatus(deps);
    const asIdentity =
      cliStatus.identity === 'user' || cliStatus.identity === 'bot' ? cliStatus.identity : undefined;
    return fetchFeishuDocViaCli(parsed, deps, { asIdentity });
  }
  if (mode === 'openapi') {
    return fetchFeishuDocViaOpenApi(parsed, creds, deps);
  }

  // Auto mode: prefer local lark-cli when installed & logged in; fall back to OpenAPI if configured
  const cliStatus = await checkLarkCliStatus(deps);
  const hasOpenApi = Boolean(creds.appId && creds.appSecret);

  if (cliStatus.installed && cliStatus.loggedIn) {
    const asIdentity =
      cliStatus.identity === 'user' || cliStatus.identity === 'bot' ? cliStatus.identity : undefined;
    try {
      return await fetchFeishuDocViaCli(parsed, deps, { asIdentity });
    } catch (cliError) {
      if (hasOpenApi) {
        const res = await fetchFeishuDocViaOpenApi(parsed, creds, deps);
        const cliReason = cliError instanceof Error ? cliError.message : String(cliError);
        return {
          ...res,
          warnings: [
            ...(res.warnings ?? []),
            `lark-cli failed and automatically fell back to OpenAPI: ${redactFeishuMessage(cliReason, { FEISHU_APP_SECRET: creds.appSecret }).slice(0, 180)}`,
          ],
        };
      }
      throw cliError;
    }
  }

  if (hasOpenApi) {
    return fetchFeishuDocViaOpenApi(parsed, creds, deps);
  }

  const nextCmd = cliStatus.recommendedCommand || (cliStatus.installed ? 'lark-cli auth login --recommend' : 'npx @larksuite/cli@latest install');
  throw new PluginError(
    'FEISHU_NOT_READY',
    cliStatus.setupState === 'not_configured'
      ? `Local lark-cli app is not configured and Feishu OpenAPI credentials are not set. Run \`${nextCmd}\` (then \`lark-cli auth login --recommend\`), configure App ID/Secret, or paste Markdown directly.`
      : cliStatus.installed
        ? `Local lark-cli is not signed in and Feishu OpenAPI credentials are not configured. Run \`${nextCmd}\`, configure App ID/Secret, or paste Markdown directly.`
        : `Neither local lark-cli nor Feishu OpenAPI credentials are available. Run \`${nextCmd}\`, configure App ID/Secret, or paste Markdown directly.`,
    400,
  );
}

// ==================== OPTIONAL BOUNDED IMAGE DOWNLOAD ====================

function detectImageExtension(buffer: Buffer): { ext: string; mimeType: string } | null {
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return { ext: '.png', mimeType: 'image/png' };
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { ext: '.jpg', mimeType: 'image/jpeg' };
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { ext: '.webp', mimeType: 'image/webp' };
  }
  if (
    buffer.length >= 6 &&
    (buffer.subarray(0, 6).toString('ascii') === 'GIF87a' ||
      buffer.subarray(0, 6).toString('ascii') === 'GIF89a')
  ) {
    return { ext: '.gif', mimeType: 'image/gif' };
  }
  return null;
}

async function readResponseBufferBounded(res: Response, maxBytes: number): Promise<Buffer> {
  const contentLengthHeader = res.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new PluginError('FEISHU_MEDIA_TOO_LARGE', 'Downloaded image exceeds size bounds.', 413);
    }
  }
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0 || buf.length > maxBytes) {
      throw new PluginError('FEISHU_MEDIA_TOO_LARGE', 'Downloaded image exceeds size bounds.', 413);
    }
    return buf;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new PluginError('FEISHU_MEDIA_TOO_LARGE', 'Downloaded image exceeds size bounds.', 413);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (total === 0) {
    throw new PluginError('FEISHU_MEDIA_TOO_LARGE', 'Downloaded image is empty.', 413);
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)), total);
}

export async function downloadFeishuMediaImage(
  rawToken: string,
  mode: 'lark-cli' | 'openapi',
  creds: FeishuOpenApiCredentials,
  deps: FeishuPluginDeps = {},
  opts?: { apiBase?: FeishuApiBase; tenantToken?: string; asIdentity?: 'user' | 'bot' },
): Promise<{ buffer: Buffer; ext: string; mimeType: string }> {
  const token = validateFeishuMediaToken(rawToken);

  if (mode === 'lark-cli') {
    const env = deps.env ?? process.env;
    const bin = deps.findLarkCli ? await deps.findLarkCli() : await findLarkCliBinary(env);
    if (!bin) {
      throw new PluginError('FEISHU_CLI_NOT_INSTALLED', 'lark-cli not found for media download.', 400);
    }
    const runExec = deps.execFile ?? defaultExecFile;
    const childEnv = buildLarkCliEnv(deps);
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'opentv-feishu-media-'));
    const downloadArgs = [
      'docs',
      '+media-download',
      ...(opts?.asIdentity ? ['--as', opts.asIdentity] : []),
      '--token',
      token,
      '--type',
      'media',
      '--output',
      './media',
      '--overwrite',
    ];
    try {
      try {
        await runExec(bin, downloadArgs, {
          cwd: tmpDir,
          timeout: CLI_MEDIA_TIMEOUT_MS,
          maxBuffer: 1024 * 1024,
          windowsHide: true,
          env: childEnv,
        });
      } catch (error) {
        const parsedErr = extractErrorOutput(error, { FEISHU_APP_SECRET: creds.appSecret });
        throw new PluginError(
          'FEISHU_MEDIA_DOWNLOAD_FAILED',
          `lark-cli failed to download media: ${parsedErr.message}`,
          502,
        );
      }
      const files = await readdir(tmpDir);
      const firstFile = files.find((f) => f.startsWith('media'));
      if (!firstFile) {
        throw new PluginError('FEISHU_MEDIA_DOWNLOAD_FAILED', 'lark-cli did not write a downloaded image file.', 502);
      }
      const fullPath = path.join(tmpDir, firstFile);
      const info = await stat(fullPath);
      if (!info.isFile()) {
        throw new PluginError('FEISHU_MEDIA_DOWNLOAD_FAILED', 'Downloaded media path is not a regular file.', 502);
      }
      if (info.size <= 0 || info.size > MAX_FEISHU_IMAGE_BYTES) {
        throw new PluginError('FEISHU_MEDIA_TOO_LARGE', 'Downloaded image exceeds size bounds.', 413);
      }
      const buffer = await readFile(fullPath);
      const detected = detectImageExtension(buffer);
      if (!detected) {
        throw new PluginError('FEISHU_MEDIA_UNSUPPORTED', 'Downloaded media is not a supported image format.', 415);
      }
      return { buffer, ...detected };
    } finally {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  // OpenAPI mode
  if (!creds.appId || !creds.appSecret) {
    throw new PluginError('FEISHU_OPENAPI_NOT_CONFIGURED', 'Feishu OpenAPI credentials not configured.', 400);
  }
  const fetchImpl = deps.fetch ?? fetch;
  const effectiveApiBase: FeishuApiBase = opts?.apiBase ?? creds.apiBase;
  const origin = resolveFeishuApiOrigin(effectiveApiBase, deps);
  const tenantToken =
    opts?.tenantToken ||
    (await acquireFeishuTenantToken(
      { appId: creds.appId, appSecret: creds.appSecret, apiBase: effectiveApiBase },
      deps,
    ));
  const secrets = {
    FEISHU_APP_SECRET: creds.appSecret,
    FEISHU_TENANT_TOKEN: tenantToken,
  };

  let res: Response;
  try {
    res = await fetchImpl(
      `${origin}/open-apis/drive/v1/medias/${encodeURIComponent(token)}/download`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${tenantToken}` },
        redirect: 'error',
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      },
    );
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new PluginError(
      'FEISHU_MEDIA_DOWNLOAD_FAILED',
      redactFeishuMessage(`Failed to download Feishu media: ${msg}`, secrets),
      502,
    );
  }

  if (!res.ok) {
    throw new PluginError('FEISHU_MEDIA_DOWNLOAD_FAILED', `Failed to download Feishu media (HTTP ${res.status}).`, 502);
  }
  const buffer = await readResponseBufferBounded(res, MAX_FEISHU_IMAGE_BYTES);
  const detected = detectImageExtension(buffer);
  if (!detected) {
    throw new PluginError('FEISHU_MEDIA_UNSUPPORTED', 'Downloaded media is not a supported image format.', 415);
  }
  return { buffer, ...detected };
}
