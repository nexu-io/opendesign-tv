import path from 'node:path';
import type { ScriptShot } from '../../shared/types.ts';
import { PluginError } from './errors.ts';

export const MAX_MARKDOWN_CHARS = 500_000;
export const MAX_NODE_PROMPT_CHARS = 60_000;
const MAX_PARSED_SHOTS = 60;

export interface PreparedMarkdownScript {
  title: string;
  markdown: string;
  nodePrompt: string;
  summary: string;
  charCount: number;
  lineCount: number;
  shots: ScriptShot[];
  warnings: string[];
}

function stripYamlFrontmatter(text: string): { frontmatterTitle?: string; body: string } {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return { body: text };
  const fm = match[1];
  const titleMatch = fm.match(/^\s*title\s*:\s*["']?([^"'\r\n]+?)["']?\s*$/m);
  return {
    frontmatterTitle: titleMatch?.[1]?.trim() || undefined,
    body: text.slice(match[0].length),
  };
}

function cleanMarkdownHeading(raw: string): string {
  return raw
    .replace(/^#{1,6}\s+/, '')
    .replace(/\s+#+\s*$/, '')
    .replace(/[*_`~[\]]/g, '')
    .trim();
}

export function extractTitleFromMarkdown(
  markdown: string,
  opts?: { explicitTitle?: string; filename?: string; fallback?: string },
): string {
  const explicit = opts?.explicitTitle?.trim();
  if (explicit) return explicit.slice(0, 120);

  const { frontmatterTitle, body } = stripYamlFrontmatter(markdown);
  if (frontmatterTitle) return frontmatterTitle.slice(0, 120);

  const h1Match = body.match(/^\s*#\s+(.+?)\s*$/m);
  if (h1Match?.[1]) {
    const cleaned = cleanMarkdownHeading(h1Match[1]);
    if (cleaned) return cleaned.slice(0, 120);
  }

  const anyHeading = body.match(/^\s*#{1,3}\s+(.+?)\s*$/m);
  if (anyHeading?.[1]) {
    const cleaned = cleanMarkdownHeading(anyHeading[1]);
    if (cleaned) return cleaned.slice(0, 120);
  }

  if (opts?.filename?.trim()) {
    const stem = path.basename(opts.filename.trim(), path.extname(opts.filename.trim())).trim();
    if (stem) return stem.slice(0, 120);
  }

  const firstLine = body
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !line.startsWith('```') && !line.startsWith('---'));
  if (firstLine) {
    return firstLine.replace(/^[#>*\-\d.\s]+/, '').trim().slice(0, 60) || opts?.fallback || '导入剧本';
  }

  return opts?.fallback || '导入剧本';
}

const SHOT_HEADING_RE =
  /^(?:镜头|分镜|场次|场景|画面|第\s*\d+\s*[镜幕场集]|shot\s*#?\d+|scene\s*#?\d+)/i;

function extractFieldLine(block: string, labels: string[]): string | undefined {
  for (const label of labels) {
    const re = new RegExp(`(?:^|\\n)\\s*(?:[-*]\\s*)?(?:\\*\\*)?${label}(?:\\*\\*)?\\s*[:：]\\s*(.+)`, 'i');
    const m = block.match(re);
    if (m?.[1]?.trim()) return m[1].trim();
  }
  return undefined;
}

function parseDurationSec(raw?: string): number {
  if (!raw) return 5;
  const m = raw.match(/(\d+(?:\.\d+)?)/);
  if (!m) return 5;
  const val = Math.round(Number(m[1]));
  return Math.max(2, Math.min(15, Number.isFinite(val) ? val : 5));
}

/**
 * Parses structured ScriptShot[] only when the document contains at least 2 explicit
 * shot/scene headings (e.g. `## 镜头 1`, `### Shot 2`, `## 第1场`).
 * General narrative / outline markdown leaves `shots` empty so ScriptNode displays
 * the editable full script text without losing prose.
 */
export function parseStructuredShotsFromMarkdown(markdown: string): ScriptShot[] {
  const lines = markdown.split('\n');
  const sections: Array<{ heading: string; bodyLines: string[] }> = [];
  let current: { heading: string; bodyLines: string[] } | null = null;

  for (const line of lines) {
    const headingMatch = line.match(/^\s*#{2,4}\s+(.+?)\s*$/);
    if (headingMatch) {
      const cleaned = cleanMarkdownHeading(headingMatch[1]);
      if (SHOT_HEADING_RE.test(cleaned)) {
        if (current) sections.push(current);
        current = { heading: cleaned, bodyLines: [] };
        continue;
      }
      if (current) {
        sections.push(current);
        current = null;
      }
      continue;
    }
    if (current) {
      current.bodyLines.push(line);
    }
  }
  if (current) sections.push(current);

  if (sections.length < 2) {
    return [];
  }

  return sections.slice(0, MAX_PARSED_SHOTS).map((sec, idx) => {
    const body = sec.bodyLines.join('\n').trim();
    const scene =
      extractFieldLine(body, ['场景', '画面', '视觉', 'scene', 'visual', 'prompt']) ||
      body.replace(/\s+/g, ' ').slice(0, 260) ||
      sec.heading;
    const dialogue = extractFieldLine(body, ['台词', '旁白', '对白', 'dialogue', 'voiceover', 'narration']);
    const camera = extractFieldLine(body, ['景别', '运镜', '镜头语言', 'camera']);
    const lighting = extractFieldLine(body, ['光影', '灯光', '氛围', 'lighting']);
    const durationRaw = extractFieldLine(body, ['时长', 'duration', 'time']);

    return {
      id: `shot-imp-${idx + 1}`,
      index: idx + 1,
      title: sec.heading.slice(0, 80),
      scene,
      visualPrompt: scene,
      ...(camera ? { camera } : {}),
      ...(lighting ? { lighting } : {}),
      ...(dialogue ? { dialogue } : {}),
      durationSec: parseDurationSec(durationRaw),
    };
  });
}

export function prepareMarkdownScript(input: {
  markdown: string;
  title?: string;
  filename?: string;
  fallbackTitle?: string;
}): PreparedMarkdownScript {
  if (typeof input.markdown !== 'string') {
    throw new PluginError('PLUGIN_INVALID_MARKDOWN', 'Markdown content must be a string.', 400);
  }

  const normalized = input.markdown
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim();

  if (!normalized) {
    throw new PluginError('PLUGIN_EMPTY_CONTENT', 'Script content cannot be empty.', 400);
  }

  if (normalized.length > MAX_MARKDOWN_CHARS) {
    throw new PluginError(
      'PLUGIN_CONTENT_TOO_LARGE',
      `Script content exceeds maximum size (${MAX_MARKDOWN_CHARS.toLocaleString()} characters).`,
      413,
    );
  }

  const title = extractTitleFromMarkdown(normalized, {
    explicitTitle: input.title,
    filename: input.filename,
    fallback: input.fallbackTitle,
  });

  const warnings: string[] = [];
  let nodePrompt = normalized;
  if (nodePrompt.length > MAX_NODE_PROMPT_CHARS) {
    nodePrompt = `${normalized.slice(0, MAX_NODE_PROMPT_CHARS)}\n\n...[已截断，完整内容已保存至项目 assets/scripts/ 目录]`;
    warnings.push(
      `Document exceeded ${MAX_NODE_PROMPT_CHARS.toLocaleString()} chars; canvas node prompt was truncated while the full Markdown was preserved in project assets.`,
    );
  }

  const lineCount = normalized.split('\n').length;
  const plainSummary = normalized
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^#+\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);

  const shots = parseStructuredShotsFromMarkdown(normalized);

  return {
    title,
    markdown: normalized,
    nodePrompt,
    summary: plainSummary,
    charCount: normalized.length,
    lineCount,
    shots,
    warnings,
  };
}
