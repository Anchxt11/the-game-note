import type { Element } from '../types';

/**
 * Undo works with snapshots of the board. While somebody else changes the board, their changes are
 * put into the snapshots too, so the difference between two snapshots is only ever this person's.
 */

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
const isMap = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isIdList = (v: unknown): v is { id: string }[] => Array.isArray(v) && v.every((i) => isMap(i) && typeof i.id === 'string');

/** Makes the change from `before` to `after` in `target`. */
const patch = (target: any, before: any, after: any): any => {
  if (same(before, after)) return target;
  if (isMap(target) && isMap(before) && isMap(after)) {
    const next = { ...target };
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (same(before[key], after[key])) continue;
      if (after[key] === undefined) delete next[key];
      else next[key] = patch(target[key], before[key], after[key]);
    }
    return next;
  }
  if (isIdList(target) && isIdList(before) && isIdList(after)) {
    const old = new Map(before.map((i) => [i.id, i]));
    const now = new Map(after.map((i) => [i.id, i]));
    const there = new Set(target.map((i) => i.id));
    return [
      ...target
        .filter((i) => !old.has(i.id) || now.has(i.id))
        .map((i) => (old.has(i.id) ? patch(i, old.get(i.id), now.get(i.id)) : i)),
      ...after.filter((i) => !old.has(i.id) && !there.has(i.id)),
    ];
  }
  return after;
};

const patchElement = (target: Element, before: Element, after: Element): Element => ({
  ...patch(target, { ...before, style: before.style || {} }, { ...after, style: after.style || {} }),
  content: patch(target.content, before.content, after.content),
  style: patch(target.style || {}, before.style || {}, after.style || {}),
});

/** The snapshots, with what somebody else changed between `before` and `after` in each of them. */
export const includeOthersChanges = (snapshots: Element[][], before: Element[], after: Element[]): Element[][] => {
  const old = new Map(before.map((e) => [e.id, e]));
  const now = new Map(after.map((e) => [e.id, e]));
  const added = after.filter((e) => !old.has(e.id));
  const removed = new Set(before.filter((e) => !now.has(e.id)).map((e) => e.id));
  const changed = new Set(after.filter((e) => old.has(e.id) && old.get(e.id) !== e).map((e) => e.id));
  if (added.length + removed.size + changed.size === 0) return snapshots;
  return snapshots.map((snapshot) => {
    const there = new Set(snapshot.map((e) => e.id));
    return [
      ...snapshot
        .filter((e) => !removed.has(e.id))
        .map((e) => (changed.has(e.id) ? patchElement(e, old.get(e.id)!, now.get(e.id)!) : e)),
      ...added.filter((e) => !there.has(e.id)),
    ];
  });
};

const differs = (a: Element, b: Element) =>
  a !== b && !same([a.x, a.y, a.width, a.height, a.z_index, a.content, a.style || {}], [b.x, b.y, b.width, b.height, b.z_index, b.content, b.style || {}]);

/** The cards that differ between two states, or null when none do. */
export const differenceBetween = (from: Element[], to: Element[]): { from: Element[]; to: Element[] } | null => {
  const old = new Map(from.map((e) => [e.id, e]));
  const now = new Map(to.map((e) => [e.id, e]));
  const difference = {
    from: from.filter((e) => !now.has(e.id) || differs(e, now.get(e.id)!)),
    to: to.filter((e) => !old.has(e.id) || differs(old.get(e.id)!, e)),
  };
  return difference.from.length + difference.to.length > 0 ? difference : null;
};
