import React, {
  forwardRef,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  formatFallbackMentionLabel,
  inferMentionKindFromToken,
  parsePromptMentions,
  resolvePromptMention,
  type PromptMentionKind,
  type PromptMentionRef,
} from '@shared/prompt-mentions';
import { tx } from '@/i18n/runtime';

export interface PromptMentionEditorHandle {
  focus: () => void;
  insertMention: (token: string, opts?: { replaceTriggerQuery?: string | null }) => void;
}

export interface PromptMentionEditorProps {
  value: string;
  refs: ReadonlyArray<PromptMentionRef>;
  isZh: boolean;
  placeholder: string;
  ariaLabel?: string;
  onChange: (nextValue: string) => void;
  onAtTrigger?: (query: string | null) => void;
  onSubmit?: () => void;
  onEditorMouseDown?: () => void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function createKindSvgIcon(kind: PromptMentionKind): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '11');
  svg.setAttribute('height', '11');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.6');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  const addPath = (d: string) => {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  };

  if (kind === 'image') {
    const rect = document.createElementNS(SVG_NS, 'rect');
    rect.setAttribute('x', '2');
    rect.setAttribute('y', '2.5');
    rect.setAttribute('width', '12');
    rect.setAttribute('height', '11');
    rect.setAttribute('rx', '2');
    svg.appendChild(rect);
    addPath('M2.5 11l3-3 2.5 2.5 2-2 3.5 3');
  } else if (kind === 'video' || kind === 'editor') {
    const rect = document.createElementNS(SVG_NS, 'rect');
    rect.setAttribute('x', '2');
    rect.setAttribute('y', '3');
    rect.setAttribute('width', '12');
    rect.setAttribute('height', '10');
    rect.setAttribute('rx', '2');
    svg.appendChild(rect);
    addPath('M6.8 6.2l3.4 1.8-3.4 1.8V6.2z');
  } else if (kind === 'audio') {
    addPath('M6 11.5V4.2l6-1.2v7.3');
    const c1 = document.createElementNS(SVG_NS, 'circle');
    c1.setAttribute('cx', '4.5');
    c1.setAttribute('cy', '11.5');
    c1.setAttribute('r', '1.5');
    svg.appendChild(c1);
    const c2 = document.createElementNS(SVG_NS, 'circle');
    c2.setAttribute('cx', '10.5');
    c2.setAttribute('cy', '10.3');
    c2.setAttribute('r', '1.5');
    svg.appendChild(c2);
  } else if (kind === 'stage3d') {
    addPath('M8 2l5 2.8v6.4L8 14l-5-2.8V4.8L8 2z');
    addPath('M8 8l5-3.2M8 8L3 4.8M8 8v6');
  } else {
    addPath('M3.5 4h9M3.5 8h9M3.5 12h6');
  }

  return svg;
}

function buildChipMeta(
  token: string,
  refs: ReadonlyArray<PromptMentionRef>,
  isZh: boolean,
): {
  displayLabel: string;
  fullTitle: string;
  kind: PromptMentionKind;
  thumbUrl?: string;
} {
  const resolved = resolvePromptMention(token, refs);
  if (resolved) {
    return {
      displayLabel: resolved.displayLabel,
      fullTitle: resolved.fullTitle,
      kind: resolved.kind,
      thumbUrl: resolved.thumbUrl,
    };
  }
  const kind = inferMentionKindFromToken(token);
  return {
    displayLabel: formatFallbackMentionLabel(token, kind, isZh),
    fullTitle: token,
    kind,
  };
}

function populateChipElement(
  chip: HTMLSpanElement,
  token: string,
  refs: ReadonlyArray<PromptMentionRef>,
  isZh: boolean,
): void {
  const meta = buildChipMeta(token, refs, isZh);
  chip.className = `otv-mention-chip otv-mention-chip-${meta.kind}`;
  chip.contentEditable = 'false';
  chip.dataset.mentionToken = token;
  chip.title = meta.fullTitle;
  chip.draggable = false;
  chip.replaceChildren();

  if (meta.thumbUrl) {
    const img = document.createElement('img');
    img.className = 'otv-mention-chip-thumb';
    img.src = meta.thumbUrl;
    img.alt = '';
    img.draggable = false;
    chip.appendChild(img);
  } else {
    const iconWrap = document.createElement('span');
    iconWrap.className = 'otv-mention-chip-icon';
    iconWrap.setAttribute('aria-hidden', 'true');
    iconWrap.appendChild(createKindSvgIcon(meta.kind));
    chip.appendChild(iconWrap);
  }

  const label = document.createElement('span');
  label.className = 'otv-mention-chip-label';
  label.textContent = meta.displayLabel;
  chip.appendChild(label);
}

function createMentionChipElement(
  token: string,
  refs: ReadonlyArray<PromptMentionRef>,
  isZh: boolean,
): HTMLSpanElement {
  const chip = document.createElement('span');
  populateChipElement(chip, token, refs, isZh);
  return chip;
}

function isMentionChip(node: Node | null | undefined): node is HTMLSpanElement {
  return (
    node !== null &&
    node !== undefined &&
    node.nodeType === Node.ELEMENT_NODE &&
    Boolean((node as HTMLElement).dataset?.mentionToken)
  );
}

function serializeChildNodes(parent: Node): string {
  let out = '';
  const children = Array.from(parent.childNodes);

  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (child.nodeType === Node.TEXT_NODE) {
      out += (child.nodeValue ?? '').replace(/\u200B/g, '');
      continue;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) {
      continue;
    }
    const el = child as HTMLElement;
    if (el.dataset.mentionToken) {
      out += `@[${el.dataset.mentionToken}]`;
      continue;
    }
    if (el.tagName === 'BR') {
      if (el.dataset.sentinel === '1') {
        continue;
      }
      const isEmptyEditorSyntheticBr = i === children.length - 1 && out.length === 0;
      if (!isEmptyEditorSyntheticBr) {
        out += '\n';
      }
      continue;
    }
    if (el.tagName === 'DIV' || el.tagName === 'P') {
      if (out.length > 0 && !out.endsWith('\n')) {
        out += '\n';
      }
      out += serializeChildNodes(el);
      continue;
    }
    out += serializeChildNodes(el);
  }

  return out;
}

function appendTextWithNewlines(container: HTMLElement, text: string): void {
  if (!text) return;
  const parts = text.split('\n');
  for (let i = 0; i < parts.length; i += 1) {
    if (parts[i].length > 0) {
      container.appendChild(document.createTextNode(parts[i]));
    }
    if (i < parts.length - 1) {
      container.appendChild(document.createElement('br'));
    }
  }
}

function renderPromptToDom(
  el: HTMLElement,
  value: string,
  refs: ReadonlyArray<PromptMentionRef>,
  isZh: boolean,
): void {
  el.replaceChildren();
  if (!value) return;
  const segments = parsePromptMentions(value, refs, isZh);
  for (const seg of segments) {
    if (seg.type === 'text') {
      appendTextWithNewlines(el, seg.text);
    } else {
      el.appendChild(createMentionChipElement(seg.token, refs, isZh));
    }
  }
  if (value.endsWith('\n')) {
    const sentinel = document.createElement('br');
    sentinel.dataset.sentinel = '1';
    el.appendChild(sentinel);
  }
}

function getCaretTriggerBeforeSelection(editor: HTMLElement): {
  query: string;
  range: Range;
} | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  if (!editor.contains(range.startContainer)) return null;
  if (range.startContainer.nodeType !== Node.TEXT_NODE) return null;

  const textNode = range.startContainer as Text;
  const before = (textNode.nodeValue ?? '').slice(0, range.startOffset);
  const match = before.match(/@([^\s@[\]]{0,24})$/);
  if (!match) return null;

  return {
    query: match[1],
    range: range.cloneRange(),
  };
}

function placeCaretAfterNode(node: Node): void {
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  if (node.nodeType === Node.TEXT_NODE) {
    range.setStart(node, (node.nodeValue ?? '').length);
    range.collapse(true);
  } else {
    range.setStartAfter(node);
    range.collapse(true);
  }
  sel.removeAllRanges();
  sel.addRange(range);
}

export const PromptMentionEditor = forwardRef<PromptMentionEditorHandle, PromptMentionEditorProps>(
  function PromptMentionEditor(
    {
      value,
      refs,
      isZh,
      placeholder,
      ariaLabel,
      onChange,
      onAtTrigger,
      onSubmit,
      onEditorMouseDown,
    },
    ref,
  ) {
    const editorRef = useRef<HTMLDivElement>(null);
    const isComposingRef = useRef(false);
    const [isComposing, setIsComposing] = useState(false);
    const lastEmittedRef = useRef<string | null>(null);
    const lastMetaSigRef = useRef<string>('');
    const savedRangeRef = useRef<Range | null>(null);

    const refsSignature = useMemo(
      () =>
        refs
          .map(
            (r) =>
              `${r.token}|${r.displayLabel}|${r.fullTitle}|${r.thumbUrl ?? ''}|${r.kind}|${(r.aliases ?? []).join(',')}`,
          )
          .join('||'),
      [refs],
    );
    const metaSignature = `${tx('1', '0')}::${refsSignature}`;

    const saveSelectionIfInside = useCallback(() => {
      const el = editorRef.current;
      const sel = window.getSelection();
      if (!el || !sel || sel.rangeCount === 0) return;
      const r = sel.getRangeAt(0);
      if (el.contains(r.startContainer)) {
        savedRangeRef.current = r.cloneRange();
      }
    }, []);

    const syncTriggerState = useCallback(() => {
      const el = editorRef.current;
      if (!el || !onAtTrigger) return;
      const trigger = getCaretTriggerBeforeSelection(el);
      if (trigger) {
        savedRangeRef.current = trigger.range;
        onAtTrigger(trigger.query);
      } else {
        onAtTrigger(null);
      }
    }, [onAtTrigger]);

    const emitCurrentDom = useCallback(() => {
      const el = editorRef.current;
      if (!el) return;
      const serialized = serializeChildNodes(el);
      lastEmittedRef.current = serialized;
      if (serialized.length === 0 && el.childNodes.length > 0) {
        el.replaceChildren();
      }
      onChange(serialized);
    }, [onChange]);

    // Sync external value or ref metadata changes into DOM without disturbing active typing
    useLayoutEffect(() => {
      const el = editorRef.current;
      if (!el || isComposingRef.current) return;

      if (lastEmittedRef.current !== value) {
        renderPromptToDom(el, value, refs, isZh);
        lastEmittedRef.current = value;
        lastMetaSigRef.current = metaSignature;
        return;
      }

      // Value unchanged: refresh existing chip visuals ONLY when ref metadata or locale actually changed
      if (lastMetaSigRef.current !== metaSignature) {
        const chips = el.querySelectorAll<HTMLSpanElement>('[data-mention-token]');
        chips.forEach((chip) => {
          const token = chip.dataset.mentionToken;
          if (token) {
            populateChipElement(chip, token, refs, isZh);
          }
        });
        lastMetaSigRef.current = metaSignature;
      }
    }, [value, refs, metaSignature, isZh]);

    const getEndInsertionRange = useCallback((el: HTMLElement): Range => {
      const range = document.createRange();
      const lastChild = el.lastChild;
      if (
        lastChild &&
        lastChild.nodeType === Node.ELEMENT_NODE &&
        (lastChild as HTMLElement).dataset.sentinel === '1'
      ) {
        range.setStartBefore(lastChild);
        range.collapse(true);
      } else {
        range.selectNodeContents(el);
        range.collapse(false);
      }
      return range;
    }, []);

    const insertPlainTextAtRange = useCallback(
      (el: HTMLElement, range: Range, rawPlain: string) => {
        const plain = rawPlain.replace(/\r\n?/g, '\n');
        if (!plain) return;
        range.deleteContents();

        const segments = parsePromptMentions(plain, refs, isZh);
        const frag = document.createDocumentFragment();
        let lastInserted: Node | null = null;

        for (const seg of segments) {
          if (seg.type === 'mention') {
            const chip = createMentionChipElement(seg.token, refs, isZh);
            frag.appendChild(chip);
            lastInserted = chip;
          } else {
            const lines = seg.text.split('\n');
            for (let i = 0; i < lines.length; i += 1) {
              if (lines[i].length > 0) {
                const tn = document.createTextNode(lines[i]);
                frag.appendChild(tn);
                lastInserted = tn;
              }
              if (i < lines.length - 1) {
                const br = document.createElement('br');
                frag.appendChild(br);
                lastInserted = br;
              }
            }
          }
        }

        range.insertNode(frag);

        if (lastInserted) {
          if (
            lastInserted.nodeType === Node.ELEMENT_NODE &&
            (lastInserted as HTMLElement).tagName === 'BR'
          ) {
            let next: Node | null = lastInserted.nextSibling;
            while (next && next.nodeType === Node.TEXT_NODE && !(next.nodeValue ?? '').length) {
              const emptyText = next;
              next = next.nextSibling;
              emptyText.parentNode?.removeChild(emptyText);
            }
            if (!next && lastInserted.parentNode) {
              const sentinel = document.createElement('br');
              sentinel.dataset.sentinel = '1';
              lastInserted.parentNode.appendChild(sentinel);
            }
          }
          placeCaretAfterNode(lastInserted);
        }

        saveSelectionIfInside();
        emitCurrentDom();
        syncTriggerState();
      },
      [refs, isZh, saveSelectionIfInside, emitCurrentDom, syncTriggerState],
    );

    useImperativeHandle(
      ref,
      () => ({
        focus: () => {
          editorRef.current?.focus();
        },
        insertMention: (token, opts) => {
          const el = editorRef.current;
          if (!el) return;

          // Resolve target range BEFORE calling el.focus(), because focusing a blurred
          // contentEditable resets selection to (el, 0) in Chromium/Safari.
          const wasFocused = document.activeElement === el;
          const sel = window.getSelection();
          let range: Range | null = null;

          if (wasFocused && sel && sel.rangeCount > 0 && el.contains(sel.getRangeAt(0).startContainer)) {
            range = sel.getRangeAt(0).cloneRange();
          } else if (
            savedRangeRef.current &&
            savedRangeRef.current.startContainer.isConnected &&
            el.contains(savedRangeRef.current.startContainer)
          ) {
            range = savedRangeRef.current.cloneRange();
          } else {
            range = getEndInsertionRange(el);
          }

          el.focus();

          // Remove trailing @query before caret if triggered by typing @
          const triggerQuery = opts?.replaceTriggerQuery;
          if (
            typeof triggerQuery === 'string' &&
            range.collapsed &&
            range.startContainer.nodeType === Node.TEXT_NODE
          ) {
            const textNode = range.startContainer as Text;
            const before = (textNode.nodeValue ?? '').slice(0, range.startOffset);
            const triggerText = `@${triggerQuery}`;
            if (before.endsWith(triggerText)) {
              range.setStart(textNode, range.startOffset - triggerText.length);
            }
          }

          range.deleteContents();

          // Ensure leading space when directly following a non-space character
          let needsLeadingSpace = false;
          if (range.startContainer.nodeType === Node.TEXT_NODE) {
            const textBefore = (range.startContainer.nodeValue ?? '').slice(0, range.startOffset);
            if (textBefore.length > 0 && !/\s$/.test(textBefore)) {
              needsLeadingSpace = true;
            }
          }

          const chip = createMentionChipElement(token, refs, isZh);
          const trailingSpace = document.createTextNode(' ');
          const frag = document.createDocumentFragment();
          if (needsLeadingSpace) {
            frag.appendChild(document.createTextNode(' '));
          }
          frag.appendChild(chip);
          frag.appendChild(trailingSpace);
          range.insertNode(frag);

          placeCaretAfterNode(trailingSpace);
          saveSelectionIfInside();
          emitCurrentDom();
          onAtTrigger?.(null);
        },
      }),
      [refs, isZh, getEndInsertionRange, saveSelectionIfInside, emitCurrentDom, onAtTrigger],
    );

    const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (isComposingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) return;

      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        onSubmit?.();
        return;
      }

      if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        const el = editorRef.current;
        const sel = window.getSelection();
        if (!el || !sel || sel.rangeCount === 0) return;
        const range = sel.getRangeAt(0);
        if (!el.contains(range.startContainer)) return;
        range.deleteContents();
        const br = document.createElement('br');
        range.insertNode(br);
        // Remove any empty split Text("") sibling created by Range.insertNode so block-end check works
        let next: Node | null = br.nextSibling;
        while (next && next.nodeType === Node.TEXT_NODE && !(next.nodeValue ?? '').length) {
          const emptyText = next;
          next = next.nextSibling;
          emptyText.parentNode?.removeChild(emptyText);
        }
        if (!next && br.parentNode) {
          const sentinel = document.createElement('br');
          sentinel.dataset.sentinel = '1';
          br.parentNode.appendChild(sentinel);
        }
        const afterBr = document.createRange();
        afterBr.setStartAfter(br);
        afterBr.collapse(true);
        sel.removeAllRanges();
        sel.addRange(afterBr);
        saveSelectionIfInside();
        emitCurrentDom();
        onAtTrigger?.(null);
        return;
      }

      if (e.key === 'Backspace' || e.key === 'Delete') {
        const el = editorRef.current;
        const sel = window.getSelection();
        if (!el || !sel || sel.rangeCount === 0 || !sel.isCollapsed) return;
        const range = sel.getRangeAt(0);
        if (!el.contains(range.startContainer)) return;

        let targetChip: HTMLSpanElement | null = null;

        if (e.key === 'Backspace') {
          if (range.startContainer.nodeType === Node.TEXT_NODE && range.startOffset === 0) {
            let prev: Node | null = range.startContainer.previousSibling;
            while (prev && prev.nodeType === Node.TEXT_NODE && !(prev.nodeValue ?? '').length) {
              prev = prev.previousSibling;
            }
            if (isMentionChip(prev)) targetChip = prev;
          } else if (range.startContainer === el && range.startOffset > 0) {
            const prev = el.childNodes[range.startOffset - 1];
            if (isMentionChip(prev)) targetChip = prev;
          }
        } else {
          if (range.startContainer.nodeType === Node.TEXT_NODE) {
            const len = (range.startContainer.nodeValue ?? '').length;
            if (range.startOffset === len) {
              let next: Node | null = range.startContainer.nextSibling;
              while (next && next.nodeType === Node.TEXT_NODE && !(next.nodeValue ?? '').length) {
                next = next.nextSibling;
              }
              if (isMentionChip(next)) targetChip = next;
            }
          } else if (range.startContainer === el && range.startOffset < el.childNodes.length) {
            const next = el.childNodes[range.startOffset];
            if (isMentionChip(next)) targetChip = next;
          }
        }

        if (targetChip) {
          e.preventDefault();
          const parent = targetChip.parentNode;
          const idx = parent ? Array.from(parent.childNodes).indexOf(targetChip) : -1;
          targetChip.remove();
          if (parent && idx >= 0) {
            const nextRange = document.createRange();
            nextRange.setStart(parent, Math.min(idx, parent.childNodes.length));
            nextRange.collapse(true);
            sel.removeAllRanges();
            sel.addRange(nextRange);
          }
          saveSelectionIfInside();
          emitCurrentDom();
          syncTriggerState();
        }
      }
    };

    const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
      e.preventDefault();
      const plain = e.clipboardData.getData('text/plain');
      if (!plain) return;
      const el = editorRef.current;
      const sel = window.getSelection();
      if (!el || !sel || sel.rangeCount === 0) return;
      const range = sel.getRangeAt(0);
      if (!el.contains(range.startContainer)) return;
      insertPlainTextAtRange(el, range, plain);
    };

    const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      const plain = e.dataTransfer.getData('text/plain');
      if (!plain) return;
      const el = editorRef.current;
      if (!el) return;

      let range: Range | null = null;
      const docWithCaret = document as Document & {
        caretRangeFromPoint?: (x: number, y: number) => Range | null;
        caretPositionFromPoint?: (
          x: number,
          y: number,
        ) => { offsetNode: Node; offset: number } | null;
      };
      if (typeof docWithCaret.caretRangeFromPoint === 'function') {
        const ptRange = docWithCaret.caretRangeFromPoint(e.clientX, e.clientY);
        if (ptRange && el.contains(ptRange.startContainer)) {
          range = ptRange;
        }
      } else if (typeof docWithCaret.caretPositionFromPoint === 'function') {
        const pos = docWithCaret.caretPositionFromPoint(e.clientX, e.clientY);
        if (pos && el.contains(pos.offsetNode)) {
          const r = document.createRange();
          r.setStart(pos.offsetNode, pos.offset);
          r.collapse(true);
          range = r;
        }
      }

      if (!range) {
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0 && el.contains(sel.getRangeAt(0).startContainer)) {
          range = sel.getRangeAt(0).cloneRange();
        } else if (
          savedRangeRef.current &&
          savedRangeRef.current.startContainer.isConnected &&
          el.contains(savedRangeRef.current.startContainer)
        ) {
          range = savedRangeRef.current.cloneRange();
        } else {
          range = getEndInsertionRange(el);
        }
      }

      el.focus();
      insertPlainTextAtRange(el, range, plain);
    };

    const handleCopyOrCut = (e: React.ClipboardEvent<HTMLDivElement>, isCut: boolean) => {
      const el = editorRef.current;
      const sel = window.getSelection();
      if (!el || !sel || sel.rangeCount === 0 || sel.isCollapsed) return;
      const range = sel.getRangeAt(0);
      if (!el.contains(range.commonAncestorContainer)) return;
      const clone = range.cloneContents();
      const tmp = document.createElement('div');
      tmp.appendChild(clone);
      if (!tmp.querySelector('[data-mention-token]')) return;

      e.preventDefault();
      e.clipboardData.setData('text/plain', serializeChildNodes(tmp));
      if (isCut) {
        range.deleteContents();
        saveSelectionIfInside();
        emitCurrentDom();
        syncTriggerState();
      }
    };

    const handleInput = () => {
      if (isComposingRef.current) return;
      saveSelectionIfInside();
      emitCurrentDom();
      syncTriggerState();
    };

    return (
      <div
        ref={editorRef}
        role="textbox"
        aria-multiline="true"
        aria-label={ariaLabel}
        contentEditable
        suppressContentEditableWarning
        spellCheck={false}
        className="otv-dock-prompt-input otv-dock-prompt-rich nowheel nodrag"
        data-placeholder={placeholder}
        data-prompt-value={value}
        data-empty={value.length === 0 && !isComposing ? 'true' : undefined}
        onInput={handleInput}
        onCompositionStart={() => {
          isComposingRef.current = true;
          setIsComposing(true);
        }}
        onCompositionEnd={() => {
          isComposingRef.current = false;
          setIsComposing(false);
          saveSelectionIfInside();
          emitCurrentDom();
          syncTriggerState();
        }}
        onKeyDown={handleKeyDown}
        onKeyUp={() => {
          if (!isComposingRef.current) {
            saveSelectionIfInside();
            syncTriggerState();
          }
        }}
        onMouseDown={(e) => {
          const target = e.target as HTMLElement | null;
          const chip = target?.closest<HTMLSpanElement>('[data-mention-token]');
          if (chip && editorRef.current?.contains(chip)) {
            // Place caret cleanly right after the clicked chip so Backspace removes it in one tap
            e.preventDefault();
            editorRef.current.focus();
            placeCaretAfterNode(chip);
            saveSelectionIfInside();
          }
          onEditorMouseDown?.();
        }}
        onMouseUp={() => {
          saveSelectionIfInside();
          syncTriggerState();
        }}
        onBlur={saveSelectionIfInside}
        onPaste={handlePaste}
        onDrop={handleDrop}
        onCopy={(e) => handleCopyOrCut(e, false)}
        onCut={(e) => handleCopyOrCut(e, true)}
      />
    );
  },
);
