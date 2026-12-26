import React from 'react';
import { icons, BookOpen } from 'lucide-react';
import type { SimRegistry } from '../sim/registry';
import { evaluate, formatValue, slugify, type Value } from '../sim/expr';
import type { EntryField, EntryWithValues } from './types';

const pascal = (kebab: string) =>
  kebab.split('-').filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join('');

/** A lucide icon by kebab-case name ("flask-conical"), with a fallback. */
export const WikiIcon: React.FC<{ name?: string | null; size?: number; color?: string; className?: string }> = ({ name, size = 16, color, className }) => {
  const Cmp = (name && (icons as Record<string, React.ComponentType<any>>)[pascal(name)]) || BookOpen;
  return <Cmp size={size} color={color} className={className} />;
};

export const ICON_NAMES: string[] = Object.keys(icons).map((n) =>
  n.replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/([A-Z])([A-Z][a-z])/g, '$1-$2').toLowerCase(),
);

export const valueOf = (e: EntryWithValues | undefined, fieldId: string): unknown =>
  e?.values.find((v) => v.field_id === fieldId)?.value;

/** A ref value normalised to a list of { id, qty }. */
export const refItems = (v: unknown): { id: string; qty: number }[] => {
  if (!v) return [];
  const list = Array.isArray(v) ? v : [v];
  return list
    .map((x: any) => (typeof x === 'string' ? { id: x, qty: 1 } : x && typeof x.id === 'string' ? { id: x.id, qty: Number(x.qty ?? 1) || 0 } : null))
    .filter(Boolean) as { id: string; qty: number }[];
};

const toValue = (field: EntryField, raw: unknown, lookupTitle: (id: string) => string | undefined): Value | undefined => {
  if (raw === undefined || raw === null) return undefined;
  switch (field.kind) {
    case 'number':
      return typeof raw === 'number' ? raw : Number(raw);
    case 'bool':
      return Boolean(raw);
    case 'ref': {
      const items = refItems(raw);
      if (!field.options?.multi && items.length === 1 && !field.options?.qty) return lookupTitle(items[0].id) ?? '';
      // Several refs (or with quantities): the total quantity, which is what formulas usually need.
      return items.reduce((s, i) => s + i.qty, 0);
    }
    case 'multi_select':
      return Array.isArray(raw) ? raw.join(', ') : String(raw);
    case 'checklist':
      return Array.isArray(raw) ? raw.filter((x: any) => x?.done).length : 0;
    default:
      return typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean' ? raw : String(raw);
  }
};

export interface FormulaResult { ok: boolean; text: string; value?: Value; /** Name of an empty property the formula needs. */ missing?: string }

class MissingValue extends Error {
  constructor(public field: string) { super(`${field} is empty`); }
}

/**
 * Evaluates a formula property of an entry. Names resolve to the entry's own properties
 * (by name or snake_case), then to project-wide variables, curves and collections.
 */
export const evaluateEntryFormula = (
  entry: EntryWithValues,
  field: EntryField,
  fields: EntryField[],
  registry: SimRegistry,
  lookupTitle: (id: string) => string | undefined,
  depth = 0,
): FormulaResult => {
  if (!field.expr?.trim()) return { ok: false, text: '' };
  if (depth > 12) return { ok: false, text: 'Formula loop' };
  const findField = (name: string) => {
    const lower = name.trim().toLowerCase();
    return fields.find((f) => f.name.trim().toLowerCase() === lower) || fields.find((f) => slugify(f.name) === slugify(name));
  };
  const res = evaluate(field.expr, {
    name: (n) => {
      const f = findField(n);
      if (f && f.id !== field.id) {
        if (f.kind === 'formula') {
          const inner = evaluateEntryFormula(entry, f, fields, registry, lookupTitle, depth + 1);
          if (!inner.ok) throw new Error(`${f.name}: ${inner.text}`);
          return inner.value;
        }
        const v = toValue(f, valueOf(entry, f.id), lookupTitle);
        if (v === undefined || (typeof v === 'number' && Number.isNaN(v))) {
          if (f.kind === 'number') throw new MissingValue(f.name);
          return 0;
        }
        return v;
      }
      const global = registry.evaluate(n);
      return global.ok ? global.value : undefined;
    },
  });
  if (!res.ok) {
    const m = /^(.*) is empty$/.exec(res.error);
    if (m) return { ok: false, text: '', missing: m[1] };
    return { ok: false, text: res.error };
  }
  return { ok: true, text: formatValue(res.value), value: res.value };
};

/** A short text version of a property value, for cards and lists. */
export const displayValue = (
  entry: EntryWithValues,
  field: EntryField,
  fields: EntryField[],
  registry: SimRegistry,
  lookupTitle: (id: string) => string | undefined,
): string => {
  if (field.kind === 'formula') {
    const r = evaluateEntryFormula(entry, field, fields, registry, lookupTitle);
    return r.ok ? `${r.text}${field.unit ? ` ${field.unit}` : ''}` : '';
  }
  const raw = valueOf(entry, field.id);
  if (raw === undefined || raw === null || raw === '') return '';
  switch (field.kind) {
    case 'number':
      return `${raw}${field.unit ? ` ${field.unit}` : ''}`;
    case 'bool':
      return raw ? 'Yes' : 'No';
    case 'ref':
      return refItems(raw)
        .map((i) => `${field.options?.qty ? `${i.qty} × ` : ''}${lookupTitle(i.id) ?? '?'}`)
        .join(', ');
    case 'multi_select':
      return Array.isArray(raw) ? raw.join(', ') : String(raw);
    case 'checklist': {
      const list = Array.isArray(raw) ? raw : [];
      return `${list.filter((x: any) => x?.done).length}/${list.length} done`;
    }
    case 'long_text':
      return String(raw).replace(/\s+/g, ' ').slice(0, 80);
    default:
      return String(raw);
  }
};
