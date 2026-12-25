import React, { useEffect, useMemo, useState } from 'react';
import { RotateCcw, History, Save } from 'lucide-react';
import { useWiki } from './WikiContext';
import { useSim } from '../sim/SimContext';
import { wikiApi } from './api';
import { displayValue } from './wikiUtils';
import { htmlToText } from './mentionUtils';
import type { EntryWithValues, Revision } from './types';

/** Word-level diff: which words were removed and which were added. */
export const diffWords = (a: string, b: string): { text: string; op: 'same' | 'del' | 'ins' }[] => {
  const x = a.split(/(\s+)/).filter(Boolean);
  const y = b.split(/(\s+)/).filter(Boolean);
  // Long texts: compare by lines' worth of words only up to a limit, to stay quick.
  if (x.length * y.length > 4_000_000) return [{ text: a, op: 'del' }, { text: b, op: 'ins' }];
  const n = x.length, m = y.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: { text: string; op: 'same' | 'del' | 'ins' }[] = [];
  const push = (text: string, op: 'same' | 'del' | 'ins') => {
    const last = out[out.length - 1];
    if (last && last.op === op) last.text += text; else out.push({ text, op });
  };
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) { push(x[i], 'same'); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) push(x[i++], 'del');
    else push(y[j++], 'ins');
  }
  while (i < n) push(x[i++], 'del');
  while (j < m) push(y[j++], 'ins');
  return out;
};

const when = (iso: string) => {
  const d = new Date(iso);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay ? `Today ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
};

interface Change { label: string; before: string; after: string }

/**
 * Version history of an entry: saved versions, what each one changes compared with the
 * entry now, and restore. Versions stay on this device.
 */
export const EntryHistory: React.FC<{ data: EntryWithValues }> = ({ data }) => {
  const wiki = useWiki();
  const { registry } = useSim();
  const [revs, setRevs] = useState<Revision[] | null>(null);
  const [pick, setPick] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = data.entry.id;
  const dataRef = React.useRef(data);
  dataRef.current = data;

  const load = () => wikiApi.listRevisions('entry', id).then((r) => {
    const list = [...r].sort((a, b) => b.created_at.localeCompare(a.created_at));
    setRevs(list);
    // Default to the newest version that differs from the entry now.
    const sig = (e: EntryWithValues | undefined) => e?.entry ? JSON.stringify([e.entry.title, e.entry.aliases, e.entry.code_name, e.entry.type_id, e.entry.body_html, [...e.values].sort((a, b) => a.field_id.localeCompare(b.field_id))]) : '';
    const now = sig(dataRef.current);
    const differing = list.find((r) => sig(r.snapshot as EntryWithValues) !== now);
    setPick((cur) => cur && list.some((x) => x.id === cur) ? cur : (differing ?? list[0])?.id ?? null);
  }).catch((e) => { console.warn('History failed to load', e); setRevs([]); });
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  const rev = revs?.find((r) => r.id === pick);
  const old = rev?.snapshot as EntryWithValues | undefined;
  const lookupTitle = (eid: string) => wiki.entries.get(eid)?.entry.title;

  const changes: Change[] = useMemo(() => {
    if (!old?.entry) return [];
    const out: Change[] = [];
    const a = old.entry, b = data.entry;
    if (a.title !== b.title) out.push({ label: 'Title', before: a.title, after: b.title });
    if ((a.aliases ?? []).join(', ') !== (b.aliases ?? []).join(', ')) out.push({ label: 'Also known as', before: (a.aliases ?? []).join(', '), after: (b.aliases ?? []).join(', ') });
    if (a.code_name !== b.code_name) out.push({ label: 'Code name', before: a.code_name, after: b.code_name });
    if (a.type_id !== b.type_id) out.push({ label: 'Type', before: wiki.getType(a.type_id)?.name ?? 'None', after: wiki.getType(b.type_id)?.name ?? 'None' });
    // Properties of either type, shown with today's field definitions.
    const fields = [...wiki.fieldsForType(b.type_id), ...wiki.fieldsForType(a.type_id)].filter((f, i, arr) => arr.findIndex((x) => x.id === f.id) === i);
    for (const f of fields) {
      if (f.kind === 'formula') continue;
      const before = displayValue(old, f, fields, registry, lookupTitle);
      const after = displayValue(data, f, fields, registry, lookupTitle);
      if (before !== after) out.push({ label: f.name, before, after });
    }
    return out;
  }, [old, data, registry]); // eslint-disable-line react-hooks/exhaustive-deps

  const bodyDiff = useMemo(() => {
    if (!old?.entry) return null;
    const a = htmlToText(old.entry.body_html), b = htmlToText(data.entry.body_html);
    return a === b ? null : diffWords(a, b);
  }, [old, data.entry.body_html]);

  const saveNow = async () => {
    await wikiApi.addRevision('entry', id, data);
    load();
  };
  const restore = async () => {
    if (!rev) return;
    setBusy(true);
    try {
      // The backend keeps what's there now as a version first, so a restore can be undone.
      const restored = await wikiApi.restoreEntryRevision(rev.id);
      wiki.replaceEntry(restored);
      await load();
    } catch (e) {
      console.error('Restore failed', e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="gn-history">
      <div className="gn-history-head">
        <span className="gn-muted">A version is kept after 30 seconds without edits and when you close the entry. Versions stay on this device.</span>
        <button className="gn-secondary-btn" onClick={saveNow} title="Keep the entry as it is now as a version"><Save size={13} /> Save version</button>
      </div>
      {revs === null && <div className="gn-muted">Loading…</div>}
      {revs && revs.length === 0 && <div className="gn-muted gn-history-empty"><History size={16} /> No versions yet.</div>}
      {revs && revs.length > 0 && (
        <div className="gn-history-body">
          <div className="gn-history-list">
            {revs.map((r) => (
              <button key={r.id} className={`gn-history-item ${r.id === pick ? 'on' : ''}`} onClick={() => setPick(r.id)}>
                <span>{when(r.created_at)}</span>
                {r.device && <span className="gn-muted">{r.device}</span>}
              </button>
            ))}
          </div>
          <div className="gn-history-diff">
            {rev && (
              <>
                <div className="gn-history-diff-head">
                  <span>Changes since {when(rev.created_at)}</span>
                  <button className="gn-primary-btn" disabled={busy || (changes.length === 0 && !bodyDiff)} onClick={restore}><RotateCcw size={13} /> Restore this version</button>
                </div>
                {changes.length === 0 && !bodyDiff && <div className="gn-muted">Same as now.</div>}
                {changes.length > 0 && (
                  <table className="gn-history-table">
                    <thead><tr><th>Property</th><th>Then</th><th>Now</th></tr></thead>
                    <tbody>
                      {changes.map((c) => (
                        <tr key={c.label}>
                          <td>{c.label}</td>
                          <td className="del">{c.before || <span className="gn-muted">empty</span>}</td>
                          <td className="ins">{c.after || <span className="gn-muted">empty</span>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {bodyDiff && (
                  <div className="gn-history-text">
                    <div className="gn-history-label">Text</div>
                    <p>{bodyDiff.map((p, i) => <span key={i} className={p.op}>{p.text}</span>)}</p>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
