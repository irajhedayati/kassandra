/**
 * Field-by-field editors for user-defined types and tuples, used by the
 * insert and update forms instead of a JSON text box:
 *
 *   UdtField                 one labelled input per field of a UDT (frozen or not)
 *   TupleField               one input per position of a tuple
 *   StructuredCollectionField the items of a list or set, or the entries of a map,
 *                            whose items (map values) are UDTs or tuples
 *
 * Each input uses the editor of its type: PrimitiveInput for native types
 * (number, date, UUID, ...), these editors again for UDTs and tuples nested
 * in them, items and entries for collections, and JSON for anything else (a
 * UDT the keyspace doesn't define, `vector`, ...). Inputs are named by their
 * path in the value, e.g. `home.street`, `pair[2]`, `visits[1].street`.
 *
 * The column's form value stays JSON text (see structured.ts): edited as
 * a draft, emitted on each change; empty fields are `null`.
 */
import { useEffect, useRef, useState } from 'react';
import { cqlTypeToString, getTypeInfo, type CqlTypeNode } from '@kassandra/shared';
import { fieldLabel, labelClass, textareaClass, type FieldProps } from './index.js';
import { PrimitiveInput } from './PrimitiveInput.js';
import { draftFromText, draftToText, emptyDraft, type Draft } from './structured.js';

interface EditorProps {
  node: CqlTypeNode;
  draft: Draft;
  onChange: (draft: Draft) => void;
  /** The value's path, naming its inputs (`home`, `home.street`, `pair[2]`). */
  path: string;
  disabled: boolean | undefined;
}

const typeLabel = (node: CqlTypeNode) => cqlTypeToString(node);
const boxClass = 'space-y-2 rounded border border-slate-200 bg-slate-50 p-2';
const removeClass = 'rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600';
const addClass = 'rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700 hover:bg-slate-100';

/** The editor of one value of type `node`. */
export function ValueEditor({ node, draft, onChange, path, disabled }: EditorProps) {
  switch (node.kind) {
    case 'primitive':
      return (
        <PrimitiveInput
          widget={getTypeInfo(node.name).widget}
          value={typeof draft === 'string' ? draft : ''}
          onChange={onChange}
          disabled={disabled}
          label={path}
        />
      );

    case 'udt': {
      const fields = typeof draft === 'object' && !Array.isArray(draft) && 'fields' in draft ? draft.fields : {};
      return (
        <div role="group" aria-label={path} className={boxClass}>
          {node.fields.map((f) => (
            <div key={f.name}>
              <span className="mb-0.5 block text-xs text-slate-600">
                <span className="font-medium text-slate-700">{f.name}</span>{' '}
                <span className="font-mono text-slate-400">{typeLabel(f.type)}</span>
              </span>
              <ValueEditor
                node={f.type}
                draft={fields[f.name] ?? emptyDraft(f.type)}
                onChange={(next) => onChange({ fields: { ...fields, [f.name]: next } })}
                path={`${path}.${f.name}`}
                disabled={disabled}
              />
            </div>
          ))}
        </div>
      );
    }

    case 'tuple': {
      const items = Array.isArray(draft) ? draft : [];
      return (
        <div role="group" aria-label={path} className={boxClass}>
          {node.elements.map((e, i) => (
            <div key={i}>
              <span className="mb-0.5 block text-xs text-slate-600">
                <span className="font-medium text-slate-700">#{i + 1}</span>{' '}
                <span className="font-mono text-slate-400">{typeLabel(e)}</span>
              </span>
              <ValueEditor
                node={e}
                draft={items[i] ?? emptyDraft(e)}
                onChange={(next) => {
                  const copy = node.elements.map((el, j) => items[j] ?? emptyDraft(el));
                  copy[i] = next;
                  onChange(copy);
                }}
                path={`${path}[${i + 1}]`}
                disabled={disabled}
              />
            </div>
          ))}
        </div>
      );
    }

    case 'list':
    case 'set': {
      const items = Array.isArray(draft) ? draft : [];
      return (
        <div role="group" aria-label={path} className={boxClass}>
          {items.length === 0 && <p className="text-xs text-slate-400">No items.</p>}
          {items.map((item, i) => (
            <div key={i} className="flex items-start gap-1.5">
              <div className="min-w-0 flex-1">
                <ValueEditor
                  node={node.element}
                  draft={item}
                  onChange={(next) => onChange(items.map((d, j) => (j === i ? next : d)))}
                  path={`${path}[${i + 1}]`}
                  disabled={disabled}
                />
              </div>
              {!disabled && (
                <button
                  type="button"
                  onClick={() => onChange(items.filter((_, j) => j !== i))}
                  className={removeClass}
                  aria-label={`Remove ${path}[${i + 1}]`}
                >
                  ×
                </button>
              )}
            </div>
          ))}
          {!disabled && (
            <button type="button" onClick={() => onChange([...items, emptyDraft(node.element)])} className={addClass}>
              + Add item
            </button>
          )}
        </div>
      );
    }

    case 'map': {
      const entries =
        typeof draft === 'object' && !Array.isArray(draft) && 'entries' in draft ? draft.entries : [];
      const keyWidget = node.key.kind === 'primitive' ? getTypeInfo(node.key.name).widget : 'text';
      const set = (i: number, patch: Partial<{ key: string; value: Draft }>) =>
        onChange({ entries: entries.map((e, j) => (j === i ? { ...e, ...patch } : e)) });
      return (
        <div role="group" aria-label={path} className={boxClass}>
          {entries.length === 0 && <p className="text-xs text-slate-400">No entries.</p>}
          {entries.map((entry, i) => (
            <div key={i} className="flex items-start gap-1.5">
              <div className="w-40 shrink-0">
                <PrimitiveInput
                  widget={keyWidget}
                  value={entry.key}
                  onChange={(key) => set(i, { key })}
                  disabled={disabled}
                  label={`${path} key ${i + 1}`}
                />
              </div>
              <div className="min-w-0 flex-1">
                <ValueEditor
                  node={node.value}
                  draft={entry.value}
                  onChange={(value) => set(i, { value })}
                  path={`${path}[${entry.key || `#${i + 1}`}]`}
                  disabled={disabled}
                />
              </div>
              {!disabled && (
                <button
                  type="button"
                  onClick={() => onChange({ entries: entries.filter((_, j) => j !== i) })}
                  className={removeClass}
                  aria-label={`Remove ${path} entry ${i + 1}`}
                >
                  ×
                </button>
              )}
            </div>
          ))}
          {!disabled && (
            <button
              type="button"
              onClick={() => onChange({ entries: [...entries, { key: '', value: emptyDraft(node.value) }] })}
              className={addClass}
            >
              + Add entry
            </button>
          )}
        </div>
      );
    }

    case 'unknown':
      return (
        <textarea
          className={textareaClass}
          rows={2}
          aria-label={path}
          title={node.reason}
          value={typeof draft === 'string' ? draft : ''}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled}
          placeholder="JSON"
          spellCheck={false}
        />
      );
  }
}

/**
 * A column edited with ValueEditor: its JSON text becomes a draft, and each
 * change goes back to the form as JSON (or '' while a column that started
 * unset is still empty).
 */
function StructuredField(props: FieldProps & { node: CqlTypeNode }) {
  const { column, value, onChange, disabled, node } = props;
  const [draft, setDraft] = useState<Draft>(() => draftFromText(node, value));
  const lastEmitted = useRef(value);
  const startedUnset = useRef(value.trim() === '');

  useEffect(() => {
    // Resync only when the value changed for a reason other than our own onChange.
    if (value !== lastEmitted.current) {
      setDraft(draftFromText(node, value));
      lastEmitted.current = value;
    }
  }, [value, node]);

  const update = (next: Draft) => {
    setDraft(next);
    const text = draftToText(node, next, startedUnset.current);
    lastEmitted.current = text;
    onChange(text);
  };

  return (
    <div>
      <span className={labelClass}>{fieldLabel(column)}</span>
      <ValueEditor node={node} draft={draft} onChange={update} path={column.name} disabled={disabled} />
    </div>
  );
}

/** A UDT column (frozen or not): one input per field. */
export function UdtField(props: FieldProps & { node: Extract<CqlTypeNode, { kind: 'udt' }> }) {
  return <StructuredField {...props} />;
}

/** A tuple column: one input per position. */
export function TupleField(props: FieldProps & { node: Extract<CqlTypeNode, { kind: 'tuple' }> }) {
  return <StructuredField {...props} />;
}

/** A list or set of UDTs or tuples, or a map whose values are: items (entries) with those editors. */
export function StructuredCollectionField(
  props: FieldProps & { node: Extract<CqlTypeNode, { kind: 'list' | 'set' | 'map' }> },
) {
  return <StructuredField {...props} />;
}
