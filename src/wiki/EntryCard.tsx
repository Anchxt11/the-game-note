import React, { useEffect } from 'react';
import { AlertTriangle } from 'lucide-react';
import type { Element } from '../types';
import { useSim } from '../sim/SimContext';
import { useWiki } from './WikiContext';
import type { EntryCardContent } from './types';
import { WikiIcon, displayValue } from './wikiUtils';
import { parseImageRef } from './ImagePicker';
import { useImagePreview } from '../services/imagePreview';

interface Props {
  el: Element;
  /** Width on screen in device pixels, which decides how detailed the cover is. */
  displayWidth: number;
  isEditing: boolean;
  onSetEditingElement: (id: string | null) => void;
}

/** A wiki entry shown on a board. Double-click (or tap) opens the entry page. */
export const EntryCard: React.FC<Props> = ({ el, displayWidth, isEditing, onSetEditingElement }) => {
  const wiki = useWiki();
  const { registry } = useSim();
  const entryId = (el.content as EntryCardContent)?.entry_id;
  const data = entryId ? wiki.entries.get(entryId) : undefined;

  // Entries from another game (or not loaded yet) are fetched on demand.
  useEffect(() => {
    if (entryId && !data && !wiki.loading) wiki.ensureEntry(entryId);
  }, [entryId, data, wiki.loading]); // eslint-disable-line react-hooks/exhaustive-deps

  // "Editing" an entry card means opening its page.
  useEffect(() => {
    if (isEditing && entryId) {
      wiki.openEntry(entryId);
      onSetEditingElement(null);
    }
  }, [isEditing, entryId]); // eslint-disable-line react-hooks/exhaustive-deps

  // The cover image, or else the first image property (a Portrait, an Icon…).
  const coverRef = (() => {
    if (!data) return null;
    if (data.entry.image_ref) return data.entry.image_ref;
    for (const f of wiki.fieldsForType(data.entry.type_id)) {
      if (f.kind !== 'image') continue;
      const v = data.values.find((x) => x.field_id === f.id)?.value;
      if (typeof v === 'string' && v) return v;
    }
    return null;
  })();
  const { fileId, url } = parseImageRef(coverRef);
  const cover = useImagePreview(fileId, url, displayWidth);

  if (!data) {
    return (
      <div className="gn-entry-card missing">
        <AlertTriangle size={14} /> <span>{wiki.loading ? 'Loading entry…' : 'This entry was archived or deleted.'}</span>
      </div>
    );
  }

  const { entry } = data;
  const type = wiki.getType(entry.type_id);
  const parent = type?.parent_type_id ? wiki.getType(type.parent_type_id) : undefined;
  const color = type?.color || parent?.color || '#8a8f98';
  const fields = wiki.fieldsForType(entry.type_id);
  const titleOf = (id: string) => wiki.entries.get(id)?.entry.title;
  const shown = fields
    .filter((f) => !['long_text', 'image', 'checklist'].includes(f.kind))
    .map((f) => ({ f, text: displayValue(data, f, fields, registry, titleOf) }))
    .filter((x) => x.text !== '')
    .slice(0, 4);
  const fromOtherGame = wiki.gameBoardId && entry.game_board_id !== wiki.gameBoardId && entry.game_board_id !== wiki.sharedBoardId;

  return (
    <div className="gn-entry-card-wrap" onDoubleClick={(e) => { e.stopPropagation(); wiki.openEntry(entry.id); }}>
    {coverRef && (
      <div className="gn-entry-card-cover">
        {cover.url && !cover.error
          ? <img src={cover.url} alt="" draggable={false} />
          : <span>{cover.loading || cover.preparing ? 'Loading image…' : 'Image unavailable'}</span>}
      </div>
    )}
    <div
      className="gn-entry-card"
      style={{ ['--gn-entry-color' as any]: color }}
    >
      <div className="gn-entry-card-kicker">
        <span className="gn-entry-badge"><WikiIcon name={entry.icon || type?.icon || parent?.icon} size={12} color="#fff" /></span>
        <span>{type ? (parent ? `${parent.name} · ${type.name}` : type.name) : 'Entry'}</span>
        {fromOtherGame && <span className="gn-entry-foreign">other game</span>}
      </div>
      <div className="gn-entry-card-title">{entry.title || 'Untitled'}</div>
      {shown.length > 0 && (
        <div className="gn-entry-card-props">
          {shown.map(({ f, text }) => (
            <div key={f.id} className="gn-entry-card-prop">
              <span className="k">{f.name}</span>
              <span className="v">{text}</span>
            </div>
          ))}
        </div>
      )}
    </div>
    </div>
  );
};
