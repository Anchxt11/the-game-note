import React from 'react';
import { Database, AlertTriangle } from 'lucide-react';
import type { Element } from '../../types';
import { useSim } from '../../sim/SimContext';
import type { CollectionContent, RecordContent } from '../../sim/model';
import { CellEditor, CellView, FIELD_GLYPH } from './collectionCells';
import { stopDrag } from './simUi';

interface Props {
  el: Element;
  isEditing: boolean;
  onSetEditingElement: (id: string | null) => void;
}

/** One collection row shown as its own card. Edits write straight back to the collection. */
export const RecordCard: React.FC<Props> = ({ el, isEditing, onSetEditingElement }) => {
  const { registry, updateContent } = useSim();
  const c = el.content as RecordContent;
  const collection = registry.getById(c.collection_id);

  if (!collection || collection.element_type !== 'collection') {
    return (
      <div className="gn-sim-card gn-record-card missing">
        <AlertTriangle size={14} /> <span>This card's collection was deleted.</span>
      </div>
    );
  }
  const content = collection.content as CollectionContent;
  const row = (content.rows || []).find((r) => r.id === c.row_id);
  if (!row) {
    return (
      <div className="gn-sim-card gn-record-card missing">
        <AlertTriangle size={14} /> <span>This row was deleted from <span className="mono">{content.name}</span>.</span>
      </div>
    );
  }

  const [primary, ...rest] = content.fields || [];
  const setCell = (fieldId: string, value: any) => {
    updateContent(collection.id, {
      ...content,
      rows: content.rows.map((r) => (r.id === row.id ? { ...r, values: { ...r.values, [fieldId]: value } } : r)),
    });
  };

  return (
    <div className={`gn-sim-card gn-record-card ${isEditing ? 'editing' : ''}`}>
      <div className="gn-record-kicker">
        <Database size={11} />
        <span className="mono">{content.name}</span>
      </div>
      {primary && (
        <div className="gn-record-title">
          {isEditing
            ? <CellEditor registry={registry} collection={collection} row={row} field={primary} onChange={(v) => setCell(primary.id, v)} />
            : registry.rowName(collection.id, row.id)}
        </div>
      )}
      <div className="gn-record-fields">
        {rest.map((f) => (
          <div key={f.id} className={`gn-record-field type-${f.type}`}>
            <span className="gn-record-label"><span className="gn-coll-glyph">{FIELD_GLYPH[f.type]}</span>{f.name}</span>
            <span className="gn-record-value">
              {isEditing
                ? <CellEditor registry={registry} collection={collection} row={row} field={f} onChange={(v) => setCell(f.id, v)} />
                : <CellView registry={registry} collection={collection} row={row} field={f} />}
            </span>
          </div>
        ))}
      </div>
      {isEditing && (
        <div className="gn-sim-form-footer" {...stopDrag}>
          <span className="gn-sim-hint">Changes update the <span className="mono">{content.name}</span> collection.</span>
          <button type="button" className="gn-sim-btn primary small" onClick={() => onSetEditingElement(null)}>Done</button>
        </div>
      )}
    </div>
  );
};
