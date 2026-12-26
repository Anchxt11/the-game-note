import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X, Search, Settings2 } from 'lucide-react';
import { isTouchPrimary } from '../utils/platform';
import { useBackButton } from '../utils/backButton';
import { useWiki } from './WikiContext';
import { WikiIcon } from './wikiUtils';
import type { EntryType } from './types';

const RECENT_KEY = 'gn_wiki_recent_types';

const readRecent = (): string[] => {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch { return []; }
};

interface Props {
  /** Called with the new entry's id once it exists. */
  onCreated: (entryId: string) => void;
  onCancel: () => void;
}

/** Pick a type (and template) and name the new entry. */
export const NewEntryDialog: React.FC<Props> = ({ onCreated, onCancel }) => {
  const wiki = useWiki();
  const [query, setQuery] = useState('');
  const [typeId, setTypeId] = useState<string | null>(null);
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const recent = useMemo(readRecent, []);

  const types = wiki.schema?.types ?? [];
  const byId = useMemo(() => new Map(types.map((t) => [t.id, t])), [types]);
  const label = (t: EntryType) => {
    const p = t.parent_type_id ? byId.get(t.parent_type_id) : undefined;
    return p ? `${p.name} · ${t.name}` : t.name;
  };
  const iconOf = (t: EntryType) => t.icon || (t.parent_type_id ? byId.get(t.parent_type_id)?.icon : null);
  const colorOf = (t: EntryType) => t.color || (t.parent_type_id ? byId.get(t.parent_type_id)?.color : null) || '#8a8f98';

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return null;
    return types.filter((t) => label(t).toLowerCase().includes(q)).slice(0, 40);
  }, [query, types]); // eslint-disable-line react-hooks/exhaustive-deps

  const groups = useMemo(() => {
    const packs = new Map<string, { type: EntryType; children: EntryType[] }[]>();
    for (const node of wiki.typeTree) {
      const key = node.type.pack ?? 'custom';
      if (!packs.has(key)) packs.set(key, []);
      packs.get(key)!.push(node);
    }
    // Simulation types first: they're what this app is mostly used for.
    return [...packs.entries()].sort(([a], [b]) => (a === 'sim' ? -1 : b === 'sim' ? 1 : 0));
  }, [wiki.typeTree]);

  const templates = (wiki.schema?.templates ?? []).filter((t) => {
    if (!typeId) return false;
    const ty = byId.get(typeId);
    return t.type_id === typeId || (ty?.parent_type_id && t.type_id === ty.parent_type_id);
  });

  useEffect(() => {
    setTemplateId(templates[0]?.id ?? null);
    // On touch screens the keyboard would cover the types.
    if (typeId && !isTouchPrimary()) setTimeout(() => titleRef.current?.focus(), 0);
  }, [typeId]); // eslint-disable-line react-hooks/exhaustive-deps

  const create = async (pickedType?: string) => {
    if (!wiki.gameBoardId || busy) return;
    const tid = pickedType ?? typeId;
    setBusy(true);
    try {
      const created = await wiki.createEntry({
        gameBoardId: wiki.gameBoardId,
        typeId: tid,
        templateId: pickedType ? null : templateId,
        title: title.trim() || (tid ? `New ${byId.get(tid)?.name ?? 'entry'}` : 'New entry'),
      });
      if (tid) localStorage.setItem(RECENT_KEY, JSON.stringify([tid, ...recent.filter((r) => r !== tid)].slice(0, 6)));
      onCreated(created.entry.id);
    } catch (e) {
      console.error('Creating entry failed', e);
      setBusy(false);
    }
  };

  const TypeButton: React.FC<{ t: EntryType; sub?: boolean }> = ({ t, sub }) => (
    <button
      className={`gn-type-option ${typeId === t.id ? 'on' : ''} ${sub ? 'sub' : ''}`}
      onClick={() => setTypeId(t.id)}
      onDoubleClick={() => create(t.id)}
    >
      <span className="gn-entry-badge" style={{ background: colorOf(t) }}><WikiIcon name={iconOf(t)} size={11} color="#fff" /></span>
      <span>{sub ? t.name : label(t)}</span>
    </button>
  );

  useBackButton(true, onCancel);

  return (
    <div className="gn-modal-backdrop" onMouseDown={onCancel} onClick={(e) => e.stopPropagation()}>
      <div className="gn-modal gn-new-entry" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') onCancel(); }}>
        <div className="gn-modal-head">
          <span>New wiki entry</span>
          <button className="gn-icon-btn" title="Edit types" onClick={() => wiki.setTypesDialogOpen(true, typeId)}><Settings2 size={15} /></button>
          <button className="gn-icon-btn" onClick={onCancel}><X size={16} /></button>
        </div>
        <div className="gn-search-box">
          <Search size={14} />
          <input autoFocus={!isTouchPrimary()} placeholder="Find a type…" value={query} onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && filtered?.[0]) setTypeId(filtered[0].id); }} />
        </div>
        <div className="gn-type-list">
          {!wiki.schema && <div className="gn-muted">Loading types…</div>}
          {filtered ? (
            filtered.length ? filtered.map((t) => <TypeButton key={t.id} t={t} />) : <div className="gn-muted">No type matches.</div>
          ) : (
            <>
              {recent.some((r) => byId.has(r)) && (
                <div className="gn-type-group">
                  <div className="gn-type-group-title">Recent</div>
                  <div className="gn-type-grid">{recent.filter((r) => byId.has(r)).map((r) => <TypeButton key={`r-${r}`} t={byId.get(r)!} />)}</div>
                </div>
              )}
              {groups.map(([pack, nodes]) => (
                <div key={pack} className="gn-type-group">
                  <div className="gn-type-group-title">{PACK_LABELS[pack] ?? pack}</div>
                  <div className="gn-type-grid">
                    {nodes.map(({ type: t, children }) => (
                      <React.Fragment key={t.id}>
                        <TypeButton t={t} />
                        {typeId && (typeId === t.id || children.some((c) => c.id === typeId)) && children.map((c) => <TypeButton key={c.id} t={c} sub />)}
                      </React.Fragment>
                    ))}
                  </div>
                </div>
              ))}
            </>
          )}
        </div>
        <div className="gn-new-entry-foot">
          <input
            ref={titleRef}
            className="gn-prop-input"
            placeholder={typeId ? `Name of the new ${byId.get(typeId)?.name.toLowerCase()}` : 'Pick a type, then name it'}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') create(); }}
          />
          {templates.length > 1 && (
            <select className="gn-prop-input" value={templateId ?? ''} onChange={(e) => setTemplateId(e.target.value || null)}>
              {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          )}
          <button className="gn-primary-btn" disabled={busy || !wiki.gameBoardId} onClick={() => create()}>Create</button>
        </div>
      </div>
    </div>
  );
};

export const PACK_LABELS: Record<string, string> = {
  core_world: 'World and story',
  core_gameplay: 'Gameplay',
  core_production: 'Production',
  sim: 'Simulation and automation',
  fantasy_rpg: 'Fantasy RPG',
  scifi: 'Sci-fi',
  horror: 'Horror',
  strategy: 'Strategy / 4X',
  card_game: 'Card game',
  platformer: 'Platformer / action',
  narrative: 'Narrative',
  survival: 'Survival / crafting',
  live_service: 'Multiplayer / live service',
  ttrpg: 'Tabletop RPG',
  custom: 'Your types',
};
