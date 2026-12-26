/**
 * Forgiving text matching for the palette and the wiki sidebar: ignores case and
 * accents, matches word prefixes and letters in order, and allows a typo or two.
 */

export const normalize = (s: string): string =>
  s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const words = (s: string) => s.split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Damerau-Levenshtein distance (with adjacent swaps), stopping early above `max`. */
export const editDistance = (a: string, b: string, max = 3): number => {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const rows: number[][] = [];
  for (let i = 0; i <= a.length; i++) rows.push([i, ...new Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) rows[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    let best = Infinity;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, rows[i - 2][j - 2] + 1);
      rows[i][j] = v;
      best = Math.min(best, v);
    }
    if (best > max) return max + 1;
  }
  return rows[a.length][b.length];
};

const allowedTypos = (len: number) => (len >= 8 ? 2 : len >= 4 ? 1 : 0);

/** How well one query word matches the text, or null. */
const wordScore = (qw: string, text: string, textWords: string[]): number | null => {
  if (textWords.some((w) => w === qw)) return 100;
  if (textWords.some((w) => w.startsWith(qw))) return 80;
  if (text.includes(qw)) return 50;
  const typos = allowedTypos(qw.length);
  if (typos > 0) {
    let best = Infinity;
    for (const w of textWords) {
      // Compare with the word, and with its start when the query is a shorter prefix.
      best = Math.min(best, editDistance(qw, w, typos), editDistance(qw, w.slice(0, qw.length), typos));
      if (best === 1) break;
    }
    if (best <= typos) return 40 - best * 12;
  }
  return null;
};

/** Letters of the query appear in order in the text ("irpl" in "iron plate"). */
const subsequence = (q: string, t: string): boolean => {
  let i = 0;
  for (const c of t) if (c === q[i]) i++;
  return i === q.length;
};

/**
 * Scores `text` against `query`: higher is better, null means no match. Every query
 * word has to match somewhere.
 */
export const fuzzyScore = (query: string, text: string): number | null => {
  const q = normalize(query).trim();
  if (!q) return 1;
  const t = normalize(text);
  if (t === q) return 1000;
  const tw = words(t);
  let score = 0;
  if (t.startsWith(q)) score += 400;
  else if (t.includes(q)) score += 200;
  const qws = words(q);
  if (qws.length === 0) return score || null;
  for (const qw of qws) {
    const s = wordScore(qw, t, tw);
    if (s === null) {
      // Initials and squashed queries ("irpl").
      // Only for short texts, starting at a word start, so it stays meaningful.
      const sq = q.replace(/\s/g, '');
      if (qws.length === 1 && sq.length >= 2 && t.length <= sq.length * 4 && tw.some((w) => w[0] === sq[0]) && subsequence(sq, t.replace(/\s/g, ''))) return 20 + score;
      return null;
    }
    score += s;
  }
  // Shorter texts rank above long ones with the same match.
  return score - Math.min(30, t.length / 4);
};

/** Best score over several texts (a title and its aliases). */
export const bestScore = (query: string, texts: (string | null | undefined)[]): number | null => {
  let best: number | null = null;
  texts.forEach((t, i) => {
    if (!t) return;
    const s = fuzzyScore(query, t);
    // Aliases count slightly less than the title.
    if (s !== null) best = Math.max(best ?? -Infinity, i === 0 ? s : s - 5);
  });
  return best;
};
