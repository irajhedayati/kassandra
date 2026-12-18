/**
 * The editing model of the UDT and tuple editors (and of lists, sets and maps
 * of them): a Draft mirrors a CqlTypeNode, holding each primitive as the text
 * of its input so half-typed values survive, and converts to and from the
 * JSON the form keeps for the column (an object for a UDT, an array for a
 * tuple, list or set, an object for a map). Empty fields become `null`.
 */
import { getTypeInfo, type CqlTypeNode } from '@kassandra/shared';

export type Draft =
  /** A primitive's input text ('' = null), or the JSON text of an `unknown` part. */
  | string
  /** A tuple's positions, or a list's / set's items. */
  | Draft[]
  /** A UDT's fields. */
  | { fields: Record<string, Draft> }
  /** A map's entries, in order. */
  | { entries: { key: string; value: Draft }[] };

type Json = null | string | number | boolean | Json[] | { [key: string]: Json };

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A primitive value as the text of its input. */
function primitiveText(node: Extract<CqlTypeNode, { kind: 'primitive' }>, value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (node.name === 'timestamp' && typeof value === 'string') return value.replace('Z', '').slice(0, 19);
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

/** The draft of `value` (decoded JSON, as the server sends a row) for `node`. */
export function toDraft(node: CqlTypeNode, value: unknown): Draft {
  switch (node.kind) {
    case 'primitive':
      return primitiveText(node, value);
    case 'udt': {
      const obj = isObject(value) ? value : {};
      return { fields: Object.fromEntries(node.fields.map((f) => [f.name, toDraft(f.type, obj[f.name])])) };
    }
    case 'tuple': {
      const arr = Array.isArray(value) ? value : [];
      return node.elements.map((e, i) => toDraft(e, arr[i]));
    }
    case 'list':
    case 'set':
      return (Array.isArray(value) ? value : []).map((v) => toDraft(node.element, v));
    case 'map':
      return {
        entries: Object.entries(isObject(value) ? value : {}).map(([key, v]) => ({
          key,
          value: toDraft(node.value, v),
        })),
      };
    case 'unknown':
      return value === null || value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value);
  }
}

/** The JSON of a draft. Numbers and booleans are re-typed; what can't be read stays text, for CQL to report. */
export function toJson(node: CqlTypeNode, draft: Draft): Json {
  switch (node.kind) {
    case 'primitive': {
      const text = typeof draft === 'string' ? draft : '';
      if (text.trim() === '') return null;
      const widget = getTypeInfo(node.name).widget;
      if (widget === 'number_int' || widget === 'number_float') {
        const n = Number(text);
        // Integers past 2^53 (bigint, varint) keep their digits.
        return Number.isNaN(n) || (widget === 'number_int' && !Number.isSafeInteger(n)) ? text : n;
      }
      if (widget === 'checkbox') return text === 'true' || text === '1';
      return text;
    }
    case 'udt': {
      const fields = isObject(draft) && 'fields' in draft ? (draft.fields as Record<string, Draft>) : {};
      return Object.fromEntries(node.fields.map((f) => [f.name, toJson(f.type, fields[f.name] ?? '')]));
    }
    case 'tuple': {
      const items = Array.isArray(draft) ? draft : [];
      return node.elements.map((e, i) => toJson(e, items[i] ?? ''));
    }
    case 'list':
    case 'set':
      return (Array.isArray(draft) ? draft : []).map((d) => toJson(node.element, d));
    case 'map': {
      const entries = isObject(draft) && 'entries' in draft ? (draft.entries as { key: string; value: Draft }[]) : [];
      return Object.fromEntries(entries.map((e) => [e.key, toJson(node.value, e.value)]));
    }
    case 'unknown': {
      const text = typeof draft === 'string' ? draft : '';
      if (text.trim() === '') return null;
      try {
        return JSON.parse(text) as Json;
      } catch {
        return text;
      }
    }
  }
}

/** True when nothing was filled in: every primitive empty, no list item or map entry. */
export function isEmptyDraft(draft: Draft): boolean {
  if (typeof draft === 'string') return draft.trim() === '';
  if (Array.isArray(draft)) return draft.every(isEmptyDraft);
  if ('fields' in draft) return Object.values(draft.fields).every(isEmptyDraft);
  return draft.entries.length === 0;
}

/** A new, empty draft for `node` (a list item or map value just added). */
export function emptyDraft(node: CqlTypeNode): Draft {
  return toDraft(node, undefined);
}

/** The draft of the form's value for the column (its JSON text; '' when unset). */
export function draftFromText(node: CqlTypeNode, text: string): Draft {
  if (!text.trim()) return emptyDraft(node);
  try {
    return toDraft(node, JSON.parse(text));
  } catch {
    return emptyDraft(node);
  }
}

/**
 * The form's value for the column: its JSON text, or '' when nothing is
 * filled in and the column started unset (so it isn't written, nor reported
 * as changed).
 */
export function draftToText(node: CqlTypeNode, draft: Draft, startedUnset: boolean): string {
  if (startedUnset && isEmptyDraft(draft)) return '';
  return JSON.stringify(toJson(node, draft));
}

/** Whether a node gets a structured editor (a UDT or tuple, or a collection of them) rather than JSON. */
export function hasStructuredEditor(node: CqlTypeNode): boolean {
  if (node.kind === 'udt' || node.kind === 'tuple') return true;
  if (node.kind === 'list' || node.kind === 'set') return node.element.kind === 'udt' || node.element.kind === 'tuple';
  if (node.kind === 'map') {
    return node.key.kind === 'primitive' && (node.value.kind === 'udt' || node.value.kind === 'tuple');
  }
  return false;
}
