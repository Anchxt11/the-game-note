import { useEffect, useState } from 'react';
import { ipcService } from '../services/ipc';
import { currentAccount } from '../services/session';

/** Who wrote a comment, saved with each message. `author` alone is what older versions show. */
export interface CommentAuthor {
  author: string;
  author_name?: string;
  author_color?: string;
}

/** Colours that stay readable under white text. Comments from before accounts keep the app's teal. */
const COLORS = ['#e0567a', '#3f7fe8', '#c9742b', '#8a5cf0', '#3d9a4e', '#d14fc0', '#c94a3a', '#2b8fb8', '#8f7a1f', '#6a6fd8'];

const key = (name: string) => name.trim().toLowerCase();

export const initialOf = (name: string) => ([...name.trim()][0] || '?').toUpperCase();

const preferredIndex = (name: string) => {
  let hash = 0;
  for (const ch of key(name)) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0;
  return hash % COLORS.length;
};

export const colorOf = (name: string) => COLORS[preferredIndex(name)];

/**
 * The colour for `name` on a board with these comments. People keep the colour they have. If two
 * picked the same one while offline, the one whose name sorts later moves to a free colour.
 */
export const pickColor = (name: string, comments: CommentAuthor[]): string => {
  const me = key(name);
  const takenByOthers = new Map<string, string[]>();
  let mine: string | undefined;
  for (const c of comments) {
    if (!c.author_name || !c.author_color) continue;
    const who = key(c.author_name);
    if (who === me) mine = c.author_color;
    else takenByOthers.set(c.author_color, [...(takenByOthers.get(c.author_color) || []), who]);
  }
  if (mine && !takenByOthers.get(mine)?.some((other) => other < me)) return mine;
  const start = preferredIndex(name);
  const inOrder = COLORS.map((_, i) => COLORS[(start + i) % COLORS.length]);
  return inOrder.find((c) => !takenByOthers.has(c)) ?? inOrder[0];
};

/** Cards that load at the same time share one lookup. */
const SHARE_MS = 1000;
let lookup: { at: number; author: Promise<CommentAuthor> } | null = null;

const loadAuthor = (name: string): Promise<CommentAuthor> => {
  if (!lookup || Date.now() - lookup.at > SHARE_MS) {
    const author = ipcService
      .getElementsByTypes(['comment', 'note'])
      .then((elements) => elements.flatMap((el) => [
        ...(Array.isArray(el.content?.messages) ? el.content.messages : []),
        ...Object.values(el.content?.inline_comments || {}).flat(),
      ] as CommentAuthor[]))
      .catch(() => [])
      .then((comments) => ({ author: initialOf(name), author_name: name, author_color: pickColor(name, comments) }));
    lookup = { at: Date.now(), author };
  }
  return lookup.author;
};

/**
 * The logged-in person, as the author of a new comment on this board. Looked up again when
 * somebody replies and when they start typing, so a colour taken in the meantime isn't used twice.
 */
export const useCommentAuthor = (messageCount: number, isTyping: boolean): CommentAuthor => {
  const name = currentAccount()?.username || 'A';
  const [author, setAuthor] = useState<CommentAuthor>({ author: initialOf(name), author_name: name, author_color: colorOf(name) });
  useEffect(() => {
    let current = true;
    loadAuthor(name).then((a) => { if (current) setAuthor(a); });
    return () => { current = false; };
  }, [name, messageCount, isTyping]);
  return author;
};
