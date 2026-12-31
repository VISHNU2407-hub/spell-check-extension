import type { EditableElement } from './detector.js';

/** Set input/textarea value in a React-compatible way and notify listeners. */
export function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  const prev = el.value;
  if (setter && prev !== value) {
    setter.call(el, value);
  } else if (prev !== value) {
    el.value = value;
  }
  el.dispatchEvent(new Event('input', { bubbles: true, cancelable: false }));
  el.dispatchEvent(new Event('change', { bubbles: true, cancelable: false }));
}

/**
 * Replace the full text of an input/textarea while preserving cursor position
 * as best as possible (adjusts offset by length delta).
 */
export function replaceInputText(
  el: HTMLInputElement | HTMLTextAreaElement,
  newText: string
): { applied: boolean; corrections: number } {
  const old = el.value;
  if (old === newText) return { applied: false, corrections: 0 };
  // Never touch while composing (IME) — caller should guard, double-check here.
  if (el.ownerDocument && (el as HTMLInputElement).matches?.(':disabled')) {
    return { applied: false, corrections: 0 };
  }
  const start = el.selectionStart ?? old.length;
  const end = el.selectionEnd ?? old.length;
  const delta = newText.length - old.length;
  setNativeValue(el, newText);
  try {
    const ns = Math.max(0, Math.min(newText.length, start + delta));
    const ne = Math.max(0, Math.min(newText.length, end + delta));
    el.setSelectionRange(ns, ne);
  } catch {
    /* some input types disallow selection */
  }
  return { applied: true, corrections: 1 };
}

function selectAllAndCollapse(doc: Document, el: HTMLElement, collapseToEnd: boolean): Selection | null {
  const sel = doc.getSelection();
  if (!sel) return null;
  if (!collapseToEnd) {
    // execCommand('selectAll') ensures Lexical's internal selection syncs cleanly.
    try {
      el.focus({ preventScroll: true });
      if (doc.execCommand('selectAll', false)) return sel;
    } catch {
      /* fallback to Range below */
    }
  }
  const range = doc.createRange();
  range.selectNodeContents(el);
  if (collapseToEnd) range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
  return sel;
}

function readNormalized(el: HTMLElement): string {
  return (el.innerText ?? el.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** Replace text inside a contenteditable element (Lexical/ProseMirror/plain safe). */
export function replaceEditableText(
  el: HTMLElement,
  newText: string
): { applied: boolean; corrections: number } {
  const old = el.innerText ?? el.textContent ?? '';
  if (old === newText) return { applied: false, corrections: 0 };
  if (el.querySelector('img, table, video, iframe')) {
    return { applied: false, corrections: 0 };
  }

  const doc = el.ownerDocument;
  const oldNorm = readNormalized(el);
  const newNorm = newText.replace(/\s+/g, ' ').trim();
  el.focus({ preventScroll: true });

  // Strategy 1: Lexical (WhatsApp Web) — dispatch a real ClipboardEvent('paste')
  // over the active selection. Return immediately if Lexical handled it
  // (defaultPrevented === true) because Lexical commits asynchronously; falling
  // through to Strategy 2/3 would append duplicate copies!
  const isLexical =
    el.hasAttribute('data-lexical-editor') ||
    !!el.querySelector('[data-lexical-text]');

  if (isLexical) {
    try {
      // 1. Select all using both Range (over real text nodes) and execCommand
      //    so Lexical's selection listener knows the entire message is selected.
      const sel = doc.getSelection();
      if (sel) {
        const range = doc.createRange();
        const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        const first = walker.nextNode();
        let last: Node | null = first;
        let n: Node | null;
        while ((n = walker.nextNode())) last = n;
        if (first && last) {
          range.setStart(first, 0);
          range.setEnd(last, (last.textContent ?? '').length);
        } else {
          range.selectNodeContents(el);
        }
        sel.removeAllRanges();
        sel.addRange(range);
        doc.dispatchEvent(new Event('selectionchange'));
      }
      // 2. Replace the selected range via paste (single atomic Lexical update).
      const dt = new DataTransfer();
      dt.setData('text/plain', newText);
      const pasteEvent = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: dt,
      });
      el.dispatchEvent(pasteEvent);
      if (pasteEvent.defaultPrevented || readNormalized(el) === newNorm || readNormalized(el) !== oldNorm) {
        return { applied: true, corrections: 1 };
      }
    } catch {
      /* fall through to insertText */
    }
  }

  // Strategy 2: select all + execCommand('insertText') — proven on ProseMirror
  // (ChatGPT), Gmail, Slack, and standard contenteditable boxes; keeps Undo.
  try {
    selectAllAndCollapse(doc, el, false);
    if (doc.execCommand('insertText', false, newText)) {
      if (readNormalized(el) === newNorm || readNormalized(el) !== oldNorm) {
        selectAllAndCollapse(doc, el, true);
        return { applied: true, corrections: 1 };
      }
    }
  } catch {
    /* fall through */
  }

  // Strategy 3: plain fallback (only if neither Lexical paste nor insertText applied).
  el.textContent = newText;
  el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: newText }));
  try {
    selectAllAndCollapse(doc, el, true);
  } catch {
    /* caret restore is best-effort */
  }
  return { applied: true, corrections: 1 };
}

export function replaceFieldText(
  el: EditableElement,
  newText: string
): { applied: boolean; corrections: number } {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    return replaceInputText(el, newText);
  }
  return replaceEditableText(el as HTMLElement, newText);
}
