import type { EntryWithValues } from './types';

/**
 * Mentions are stored in rich text as
 *   <a class="gn-mention" data-entry="ID" data-auto="1" contenteditable="false">Title</a>
 * `data-auto` means the text follows the entry's title when it is renamed. Mentions made
 * from existing words (an alias, a plural) leave it out and keep their text.
 */

export interface MentionMatcher {
  /** Group 1: the character before the name (or empty at the start). Group 2: the name. */
  re: RegExp;
  byName: Map<string, string>;
}

export interface MentionIndex {
  titles: Map<string, string>;
  /** Finds entry names in plain text, for unlinked mentions. Null when that is turned off. */
  matcher: MentionMatcher | null;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Shortest title or alias that is looked for in text: shorter words match too much. */
const MIN_NAME = 3;

export const buildMentionIndex = (entries: Iterable<EntryWithValues>, withMatcher: boolean): MentionIndex => {
  const titles = new Map<string, string>();
  const byName = new Map<string, string>();
  for (const { entry } of entries) {
    if (entry.archived_at) continue;
    titles.set(entry.id, entry.title);
    if (!withMatcher) continue;
    for (const name of [entry.title, ...entry.aliases]) {
      const n = name.trim();
      if (n.length < MIN_NAME) continue;
      const key = n.toLowerCase();
      if (!byName.has(key)) byName.set(key, entry.id);
    }
  }
  if (!withMatcher || byName.size === 0) return { titles, matcher: null };
  const alts = [...byName.keys()].sort((a, b) => b.length - a.length).map(escapeRe).join('|');
  // No lookbehind: older WebKitGTK builds lack it. The name may take a plural or possessive ending.
  const re = new RegExp(`(^|[^\\p{L}\\p{N}_])(${alts})(?:'s|\u2019s|es|s)?(?![\\p{L}\\p{N}_])`, 'giu');
  return { titles, matcher: { re, byName } };
};

/** A key that changes only when titles or aliases change (not on every body edit). */
export const mentionIndexKey = (entries: Iterable<EntryWithValues>): string => {
  const parts: string[] = [];
  for (const { entry } of entries) parts.push(`${entry.id}\u0001${entry.title}\u0001${entry.aliases.join('\u0002')}`);
  return parts.sort().join('\u0003');
};

export const mentionElement = (doc: Document, entryId: string, text: string, auto: boolean): HTMLAnchorElement => {
  const a = doc.createElement('a');
  a.className = 'gn-mention';
  a.setAttribute('data-entry', entryId);
  if (auto) a.setAttribute('data-auto', '1');
  a.setAttribute('contenteditable', 'false');
  a.textContent = text;
  return a;
};

const parse = (html: string) => {
  const doc = new DOMParser().parseFromString(`<!doctype html><body>${html}</body>`, 'text/html');
  return { doc, body: doc.body };
};

const SKIP_TAGS = new Set(['A', 'CODE', 'PRE', 'SCRIPT', 'STYLE', 'TEXTAREA']);

interface Candidate { node: Text; start: number; end: number; entryId: string }

/**
 * The first plain-text occurrence of each entry that the text doesn't already link to.
 * Skips links, code and {{formula}} placeholders.
 */
const findCandidates = (body: HTMLElement, m: MentionMatcher, selfId?: string): Candidate[] => {
  const linked = new Set<string>();
  body.querySelectorAll('[data-entry]').forEach((el) => {
    if (el.classList.contains('gn-mention')) linked.add(el.getAttribute('data-entry') || '');
  });
  if (selfId) linked.add(selfId);
  const walker = body.ownerDocument.createTreeWalker(body, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => {
      for (let p = n.parentElement; p && p !== body; p = p.parentElement) {
        if (SKIP_TAGS.has(p.tagName) || p.getAttribute('contenteditable') === 'false') return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const out: Candidate[] = [];
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const text = n.data;
    if (text.trim().length < MIN_NAME) continue;
    const braces: [number, number][] = [];
    const braceRe = /\{\{[\s\S]*?\}\}/g;
    for (let b = braceRe.exec(text); b; b = braceRe.exec(text)) braces.push([b.index, b.index + b[0].length]);
    m.re.lastIndex = 0;
    for (let r = m.re.exec(text); r; r = m.re.exec(text)) {
      const start = r.index + r[1].length;
      const end = start + r[2].length;
      if (r[0].length === 0) m.re.lastIndex++;
      if (braces.some(([s, e]) => start >= s && start < e)) continue;
      const entryId = m.byName.get(r[2].toLowerCase());
      if (!entryId || linked.has(entryId)) continue;
      linked.add(entryId);
      out.push({ node: n, start, end, entryId });
    }
  }
  return out;
};

/** Replaces each candidate's text range with the node `make` returns. Last first, so offsets hold. */
const wrapCandidates = (cands: Candidate[], make: (c: Candidate, text: string) => Node) => {
  for (let i = cands.length - 1; i >= 0; i--) {
    const c = cands[i];
    const range = c.node.ownerDocument.createRange();
    range.setStart(c.node, c.start);
    range.setEnd(c.node, c.end);
    const text = range.toString();
    range.deleteContents();
    range.insertNode(make(c, text));
  }
};

/**
 * The note HTML as shown outside editing: mention texts follow renamed entries and, when
 * the matcher is on, the first unlinked mention of each entry is highlighted.
 * Returns the input unchanged when there is nothing to do.
 */
export const decorateMentions = (html: string, index: MentionIndex, selfId?: string): string => {
  if (!html) return html;
  const hasMentions = html.includes('data-entry=');
  if (!hasMentions && !index.matcher) return html;
  const { doc, body } = parse(html);
  let changed = false;
  if (hasMentions) {
    body.querySelectorAll('a.gn-mention[data-entry]').forEach((a) => {
      const title = index.titles.get(a.getAttribute('data-entry') || '');
      if (a.getAttribute('data-auto') && title && a.textContent !== title) {
        a.textContent = title;
        changed = true;
      }
    });
  }
  if (index.matcher) {
    const cands = findCandidates(body, index.matcher, selfId);
    if (cands.length) {
      changed = true;
      wrapCandidates(cands, (c, text) => {
        const s = doc.createElement('span');
        s.className = 'gn-unlinked';
        s.setAttribute('data-entry', c.entryId);
        s.setAttribute('title', `Mentions “${index.titles.get(c.entryId) ?? text}”. Click to link it.`);
        s.textContent = text;
        return s;
      });
    }
  }
  return changed ? body.innerHTML : html;
};

/** The source HTML with the highlighted unlinked mention of `entryId` turned into a link. */
export const linkUnlinkedMention = (html: string, index: MentionIndex, entryId: string): string => {
  if (!index.matcher) return html;
  const { doc, body } = parse(html);
  const cand = findCandidates(body, index.matcher).filter((c) => c.entryId === entryId).slice(0, 1);
  if (!cand.length) return html;
  wrapCandidates(cand, (c, text) => mentionElement(doc, c.entryId, text, text === index.titles.get(c.entryId)));
  return body.innerHTML;
};

/** Plain text of some HTML, for previews. */
export const htmlToText = (html: string): string => {
  if (!html) return '';
  const { body } = parse(html);
  body.querySelectorAll('br, p, div, li, h1, h2, h3').forEach((el) => el.append(' '));
  return (body.textContent || '').replace(/\s+/g, ' ').trim();
};

/** Ranks entries for the @ picker: title prefix, word prefix, alias, then anywhere. */
export const rankEntries = (entries: Iterable<EntryWithValues>, query: string, limit = 8): EntryWithValues[] => {
  const q = query.trim().toLowerCase();
  const scored: { e: EntryWithValues; s: number }[] = [];
  for (const e of entries) {
    if (e.entry.archived_at) continue;
    const t = e.entry.title.toLowerCase();
    let s = -1;
    if (!q) s = 1;
    else if (t === q) s = 100;
    else if (t.startsWith(q)) s = 80;
    else if (t.split(/[\s\-_]+/).some((w) => w.startsWith(q))) s = 60;
    else if (e.entry.aliases.some((a) => a.toLowerCase().startsWith(q))) s = 50;
    else if (t.includes(q)) s = 30;
    else if (e.entry.aliases.some((a) => a.toLowerCase().includes(q)) || e.entry.code_name.toLowerCase().includes(q)) s = 20;
    if (s >= 0) scored.push({ e, s });
  }
  scored.sort((a, b) => b.s - a.s || b.e.entry.updated_at.localeCompare(a.e.entry.updated_at));
  return scored.slice(0, limit).map((x) => x.e);
};
