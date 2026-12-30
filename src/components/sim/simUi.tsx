import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import './sim.css';
import { useSim } from '../../sim/SimContext';
import { BUILTIN_NAMES } from '../../sim/expr';

/** Spread onto interactive bits inside a card so pressing them doesn't drag the card. */
export const stopDrag = {
  onPointerDown: (e: React.PointerEvent) => e.stopPropagation(),
  onMouseDown: (e: React.MouseEvent) => e.stopPropagation(),
  onTouchStart: (e: React.TouchEvent) => e.stopPropagation(),
  onDoubleClick: (e: React.MouseEvent) => e.stopPropagation(),
};

/**
 * For tables and charts that fill a card: a mouse can point at them without dragging the
 * card, while a finger or pen still moves the card, since there is little else to hold.
 */
export const stopMouseDrag = {
  ...stopDrag,
  onPointerDown: (e: React.PointerEvent) => { if (e.pointerType === 'mouse') e.stopPropagation(); },
  onTouchStart: undefined,
};

/** Text input that commits on blur/Enter (not every keystroke) and reverts on Escape. */
export const CommitInput: React.FC<{
  value: string;
  onCommit: (v: string) => void;
  className?: string;
  placeholder?: string;
  autoFocus?: boolean;
  type?: string;
  title?: string;
  style?: React.CSSProperties;
  invalid?: boolean;
  ariaLabel?: string;
  selectOnFocus?: boolean;
}> = ({ value, onCommit, className, placeholder, autoFocus, type = 'text', title, style, invalid, ariaLabel, selectOnFocus }) => {
  const [draft, setDraft] = useState(value);
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setDraft(value); }, [value]);
  const commit = () => { if (draft !== value) onCommit(draft); };
  return (
    <input
      type={type}
      className={`gn-sim-input ${invalid ? 'invalid' : ''} ${className || ''}`}
      value={draft}
      placeholder={placeholder}
      autoFocus={autoFocus}
      title={title}
      style={style}
      aria-label={ariaLabel || placeholder}
      spellCheck={false}
      onFocus={(e) => { focused.current = true; if (selectOnFocus) e.currentTarget.select(); }}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => { focused.current = false; commit(); }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') { e.preventDefault(); (e.currentTarget as HTMLInputElement).blur(); }
        if (e.key === 'Escape') { setDraft(value); focused.current = false; requestAnimationFrame(() => (e.target as HTMLInputElement).blur()); }
      }}
      {...stopDrag}
    />
  );
};

/**
 * Formula input with autocomplete for variables, curves, collections, fields and functions.
 * Commits on blur/Enter.
 */
export const FormulaInput: React.FC<{
  value: string;
  onCommit: (v: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
  extraNames?: { name: string; kind: string }[];
  invalid?: boolean;
  className?: string;
  ariaLabel?: string;
}> = ({ value, onCommit, placeholder, autoFocus, extraNames, invalid, className, ariaLabel }) => {
  const { registry } = useSim();
  const [draft, setDraft] = useState(value);
  const [caret, setCaret] = useState(0);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setDraft(value); }, [value]);

  const word = useMemo(() => {
    const before = draft.slice(0, caret);
    const m = /[A-Za-z_][A-Za-z0-9_]*$/.exec(before);
    return m ? { text: m[0], start: caret - m[0].length } : null;
  }, [draft, caret]);

  const suggestions = useMemo(() => {
    if (!word || word.text.length < 1) return [];
    const q = word.text.toLowerCase();
    const pool = [
      ...(extraNames || []),
      ...registry.allNames(),
      ...BUILTIN_NAMES.map((n) => ({ name: n, kind: 'function' })),
      { name: 'IF', kind: 'function' },
      { name: 'CURVE', kind: 'function' },
    ];
    const seen = new Set<string>();
    return pool
      .filter((s) => s.name.toLowerCase().startsWith(q) && s.name.toLowerCase() !== q)
      .filter((s) => { const k = s.name.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; })
      .slice(0, 7);
  }, [word, registry, extraNames]);

  useEffect(() => { setActive(0); }, [suggestions.length, word?.text]);

  const accept = (name: string, kind: string) => {
    if (!word) return;
    const needsBrackets = /\s/.test(name);
    const insert = needsBrackets ? `[${name}]` : name;
    const isCall = kind === 'function' || kind === 'curve';
    const tail = isCall ? '(' : '';
    const next = draft.slice(0, word.start) + insert + tail + draft.slice(caret);
    const pos = word.start + insert.length + tail.length;
    pendingCaret.current = pos;
    setDraft(next);
    setCaret(pos);
    setOpen(false);
  };

  // Place the caret right after the inserted name in the same frame, so fast typing
  // that follows an autocomplete lands in the right spot.
  const pendingCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (pendingCaret.current === null) return;
    inputRef.current?.setSelectionRange(pendingCaret.current, pendingCaret.current);
    pendingCaret.current = null;
  }, [draft]);

  const showList = open && focused.current && suggestions.length > 0;

  return (
    <div className={`gn-sim-formula ${className || ''}`} {...stopDrag}>
      <input
        ref={inputRef}
        className={`gn-sim-input mono ${invalid ? 'invalid' : ''}`}
        value={draft}
        placeholder={placeholder}
        autoFocus={autoFocus}
        aria-label={ariaLabel || placeholder}
        spellCheck={false}
        autoComplete="off"
        onFocus={() => { focused.current = true; }}
        onChange={(e) => { setDraft(e.target.value); setCaret(e.target.selectionStart || 0); setOpen(true); }}
        onSelect={(e) => setCaret((e.target as HTMLInputElement).selectionStart || 0)}
        onBlur={() => {
          focused.current = false;
          setOpen(false);
          if (draft !== value) onCommit(draft);
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (showList) {
            if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => (a + 1) % suggestions.length); return; }
            if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => (a - 1 + suggestions.length) % suggestions.length); return; }
            if (e.key === 'Tab' || e.key === 'Enter') {
              e.preventDefault();
              const s = suggestions[active];
              accept(s.name, s.kind);
              return;
            }
            if (e.key === 'Escape') { e.preventDefault(); setOpen(false); return; }
          }
          if (e.key === 'Enter') { e.preventDefault(); inputRef.current?.blur(); }
          if (e.key === 'Escape') { setDraft(value); focused.current = false; requestAnimationFrame(() => inputRef.current?.blur()); }
        }}
      />
      {showList && (
        <div className="gn-sim-suggest" role="listbox">
          {suggestions.map((s, i) => (
            <div
              key={`${s.kind}:${s.name}`}
              role="option"
              aria-selected={i === active}
              className={`gn-sim-suggest-item ${i === active ? 'active' : ''}`}
              onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); accept(s.name, s.kind); }}
            >
              <span className="mono">{s.name}</span>
              <span className={`gn-sim-kind ${s.kind}`}>{s.kind}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export const ErrorBadge: React.FC<{ code: string; message: string }> = ({ code, message }) => (
  <span className="gn-sim-error" title={message}>{code}</span>
);
