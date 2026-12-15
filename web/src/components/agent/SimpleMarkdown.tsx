import React, { useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Copy, ExternalLink, FileText } from 'lucide-react';
import { useAppStore } from '@/store/useAppStore';
import { Button } from 'open-design-ui/button';
import { tx } from '@/i18n/runtime';

export interface SimpleMarkdownProps {
  text: string;
  projectId?: string | null;
  compact?: boolean;
  isZh?: boolean;
}

const FILE_CHIP_RE =
  /((?:assets|canvases)\/[A-Za-z0-9_.\-/]+|project\.json)(?::(\d+))?/g;

const CodeBlock: React.FC<{ lang: string; code: string; isZh: boolean }> = ({ lang, code, isZh }) => {
  const lineCount = useMemo(() => code.split('\n').length, [code]);
  const [collapsed, setCollapsed] = useState(lineCount > 14);
  const [copied, setCopied] = useState(false);

  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation();
    void navigator.clipboard?.writeText(code);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div className="otv-md-codeblock">
      <div
        className="otv-md-codeblock-header"
        onClick={() => setCollapsed((c) => !c)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setCollapsed((c) => !c);
          }
        }}
      >
        <span className="otv-md-codeblock-title">
          {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
          <span>{lang || 'text'}</span>
          <span className="otv-md-codeblock-lines">
            {lineCount} {tx('行', 'lines')}
          </span>
        </span>
        <Button variant="plain"
          type="button"
          className="otv-md-copy-btn"
          onClick={handleCopy}
          title={tx('复制代码', 'Copy code')}
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
          <span>{copied ? (tx('已复制', 'Copied')) : tx('复制', 'Copy')}</span>
        </Button>
      </div>
      {!collapsed && (
        <pre className="otv-md-pre">
          <code>{code}</code>
        </pre>
      )}
    </div>
  );
};

export const SimpleMarkdown: React.FC<SimpleMarkdownProps> = ({
  text,
  projectId,
  compact = false,
  isZh = true,
}) => {
  const openFilePreview = useAppStore((s) => s.openFilePreview);
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const resolvedProjectId = projectId ?? activeProjectId;

  const renderInline = (line: string, keyPrefix: string): React.ReactNode[] => {
    const out: React.ReactNode[] = [];
    // Tokenize markdown links, inline code, bold, italic
    const tokenRe = /(\[([^\]]+)\]\(([^)]+)\)|`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*)/g;
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    let idx = 0;

    const pushPlainWithFileChips = (plain: string, baseKey: string) => {
      if (!plain) return;
      let fileLast = 0;
      let fm: RegExpExecArray | null;
      FILE_CHIP_RE.lastIndex = 0;
      while ((fm = FILE_CHIP_RE.exec(plain)) !== null) {
        if (fm.index > fileLast) {
          out.push(plain.slice(fileLast, fm.index));
        }
        const relPath = fm[1];
        const lineNum = fm[2] ? Number(fm[2]) : undefined;
        if (resolvedProjectId) {
          out.push(
            <Button variant="plain"
              key={`${baseKey}-f-${fm.index}`}
              type="button"
              className="otv-md-file-chip"
              onClick={() => openFilePreview(resolvedProjectId, relPath, lineNum)}
              title={relPath}
            >
              <FileText size={11} />
              <span>{fm[0]}</span>
            </Button>,
          );
        } else {
          out.push(<code key={`${baseKey}-fc-${fm.index}`}>{fm[0]}</code>);
        }
        fileLast = fm.index + fm[0].length;
      }
      if (fileLast < plain.length) {
        out.push(plain.slice(fileLast));
      }
    };

    while ((match = tokenRe.exec(line)) !== null) {
      if (match.index > lastIndex) {
        pushPlainWithFileChips(line.slice(lastIndex, match.index), `${keyPrefix}-p-${idx}`);
      }
      if (match[2] !== undefined && match[3] !== undefined) {
        const label = match[2];
        const href = match[3].trim();
        const isWorkspacePath =
          /^(?:\.\/|\/)?(?:assets|canvases)\//.test(href) || href === 'project.json';
        if (isWorkspacePath && resolvedProjectId) {
          const clean = href.replace(/^\.?\//, '');
          out.push(
            <Button variant="plain"
              key={`${keyPrefix}-l-${idx}`}
              type="button"
              className="otv-md-file-chip"
              onClick={() => openFilePreview(resolvedProjectId, clean)}
            >
              <FileText size={11} />
              <span>{label}</span>
            </Button>,
          );
        } else if (/^https?:\/\//i.test(href)) {
          out.push(
            <a
              key={`${keyPrefix}-a-${idx}`}
              href={href}
              target="_blank"
              rel="noreferrer noopener"
              className="otv-md-link"
            >
              <span>{label}</span>
              <ExternalLink size={11} />
            </a>,
          );
        } else {
          out.push(<span key={`${keyPrefix}-s-${idx}`}>{label}</span>);
        }
      } else if (match[4] !== undefined) {
        const codeStr = match[4];
        const fileMatch = /^(?:assets|canvases)\/[A-Za-z0-9_.\-/]+(?::\d+)?$|^project\.json$/.exec(codeStr.trim());
        if (fileMatch && resolvedProjectId) {
          const [p, l] = codeStr.trim().split(':');
          out.push(
            <Button variant="plain"
              key={`${keyPrefix}-icf-${idx}`}
              type="button"
              className="otv-md-file-chip"
              onClick={() => openFilePreview(resolvedProjectId, p, l ? Number(l) : undefined)}
            >
              <FileText size={11} />
              <span>{codeStr}</span>
            </Button>,
          );
        } else {
          out.push(
            <code key={`${keyPrefix}-ic-${idx}`} className="otv-md-inline-code">
              {codeStr}
            </code>,
          );
        }
      } else if (match[5] !== undefined) {
        out.push(<strong key={`${keyPrefix}-b-${idx}`}>{match[5]}</strong>);
      } else if (match[6] !== undefined) {
        out.push(<em key={`${keyPrefix}-i-${idx}`}>{match[6]}</em>);
      }
      lastIndex = match.index + match[0].length;
      idx += 1;
    }

    if (lastIndex < line.length) {
      pushPlainWithFileChips(line.slice(lastIndex), `${keyPrefix}-tail`);
    }
    return out;
  };

  const blocks = useMemo(() => {
    const normalized = (text || '').replace(/\r\n/g, '\n');
    const segments: Array<
      | { type: 'code'; lang: string; content: string }
      | { type: 'text'; content: string }
    > = [];
    const fenceRe = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = fenceRe.exec(normalized)) !== null) {
      if (m.index > last) {
        segments.push({ type: 'text', content: normalized.slice(last, m.index) });
      }
      segments.push({ type: 'code', lang: m[1] || '', content: m[2].replace(/\n$/, '') });
      last = m.index + m[0].length;
    }
    if (last < normalized.length) {
      segments.push({ type: 'text', content: normalized.slice(last) });
    }
    return segments;
  }, [text]);

  return (
    <div className={`otv-md ${compact ? 'is-compact' : ''}`}>
      {blocks.map((seg, segIdx) => {
        if (seg.type === 'code') {
          return <CodeBlock key={`cb-${segIdx}`} lang={seg.lang} code={seg.content} isZh={isZh} />;
        }
        const lines = seg.content.split('\n');
        const elements: React.ReactNode[] = [];
        let listItems: { ordered: boolean; items: string[] } | null = null;
        let quoteLines: string[] = [];

        const flushList = (keySuffix: string) => {
          if (!listItems) return;
          const Tag = listItems.ordered ? 'ol' : 'ul';
          elements.push(
            <Tag key={`list-${segIdx}-${keySuffix}`} className="otv-md-list">
              {listItems.items.map((item, ii) => (
                <li key={ii}>{renderInline(item, `li-${segIdx}-${keySuffix}-${ii}`)}</li>
              ))}
            </Tag>,
          );
          listItems = null;
        };

        const flushQuote = (keySuffix: string) => {
          if (!quoteLines.length) return;
          elements.push(
            <blockquote key={`q-${segIdx}-${keySuffix}`} className="otv-md-quote">
              {quoteLines.map((ql, qi) => (
                <div key={qi}>{renderInline(ql, `ql-${segIdx}-${keySuffix}-${qi}`)}</div>
              ))}
            </blockquote>,
          );
          quoteLines = [];
        };

        lines.forEach((line, li) => {
          const trimmed = line.trim();
          const ulMatch = /^[-*•]\s+(.*)$/.exec(trimmed);
          const olMatch = /^\d+\.\s+(.*)$/.exec(trimmed);
          const quoteMatch = /^>\s?(.*)$/.exec(trimmed);
          const hMatch = /^(#{1,4})\s+(.*)$/.exec(trimmed);

          if (quoteMatch) {
            flushList(`b-${li}`);
            quoteLines.push(quoteMatch[1]);
            return;
          }
          flushQuote(`a-${li}`);

          if (ulMatch || olMatch) {
            const ordered = Boolean(olMatch);
            const itemText = (ulMatch?.[1] ?? olMatch?.[1] ?? '').trim();
            if (!listItems || listItems.ordered !== ordered) {
              flushList(`s-${li}`);
              listItems = { ordered, items: [] };
            }
            listItems.items.push(itemText);
            return;
          }
          flushList(`a-${li}`);

          if (!trimmed) {
            return;
          }
          if (/^---+$/.test(trimmed)) {
            elements.push(<hr key={`hr-${segIdx}-${li}`} className="otv-md-hr" />);
            return;
          }
          if (hMatch) {
            const level = Math.min(4, hMatch[1].length);
            const cls = `otv-md-h otv-md-h${level}`;
            elements.push(
              <div key={`h-${segIdx}-${li}`} className={cls}>
                {renderInline(hMatch[2], `h-${segIdx}-${li}`)}
              </div>,
            );
            return;
          }
          elements.push(
            <p key={`p-${segIdx}-${li}`} className="otv-md-p">
              {renderInline(line, `p-${segIdx}-${li}`)}
            </p>,
          );
        });

        flushList('end');
        flushQuote('end');
        return <React.Fragment key={`seg-${segIdx}`}>{elements}</React.Fragment>;
      })}
    </div>
  );
};
