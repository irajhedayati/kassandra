/**
 * One input for a value of a native CQL type, picked by its widget kind: a
 * number, date, time or date-time input, a checkbox, a dropdown of enum
 * values, or a text input (with a placeholder for UUIDs, addresses, ...). Used
 * for list items and for the fields of UDT and tuple editors.
 */
import type { WidgetKind } from '@kassandra/shared';
import { OptionDropdown } from '../../OptionDropdown.js';
import { inputClass } from './index.js';

const ITEM_PLACEHOLDERS: Partial<Record<WidgetKind, string>> = {
  uuid: 'UUID',
  inet: 'IP address',
  duration: 'e.g. 12h30m',
  blob_hex: 'Hex string',
};

export interface PrimitiveInputProps {
  widget: WidgetKind;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean | undefined;
  /** Accessible name of the input. */
  label: string;
  /** Pick the value from these instead of typing it. */
  enumValues?: string[] | undefined;
}

export function PrimitiveInput({ widget, value, onChange, disabled, label, enumValues }: PrimitiveInputProps) {
  if (enumValues) {
    return (
      <div className="flex-1">
        <OptionDropdown
          label={label}
          value={value}
          options={[
            { value: '', label: '-- select --' },
            // Keep a current value that isn't in the defined list visible.
            ...(value && !enumValues.includes(value) ? [value, ...enumValues] : enumValues).map((v) => ({
              value: v,
              label: v,
            })),
          ]}
          onChange={onChange}
          disabled={disabled}
          buttonClassName="w-full px-2 py-1.5"
          listClassName="w-auto"
        />
      </div>
    );
  }
  if (widget === 'checkbox') {
    return (
      <label className="flex flex-1 items-center gap-2">
        <input
          type="checkbox"
          className="h-4 w-4 rounded border-slate-300 text-blue-600 dark:text-blue-400 focus:ring-blue-500"
          checked={value === 'true' || value === '1'}
          aria-label={label}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked ? 'true' : 'false')}
        />
        <span className="text-sm text-slate-600">{value || 'false'}</span>
      </label>
    );
  }
  const common = {
    className: `${inputClass} flex-1`,
    value,
    disabled,
    'aria-label': label,
    onChange: (e: { target: { value: string } }) => onChange(e.target.value),
  };
  switch (widget) {
    case 'number_int':
    case 'number_float':
      return <input type="number" step={widget === 'number_float' ? 'any' : '1'} {...common} />;
    case 'date':
      return <input type="date" {...common} />;
    case 'time':
      return <input type="time" step="1" {...common} />;
    case 'datetime':
      return (
        <input
          type="datetime-local"
          step="1"
          {...common}
          value={value.endsWith('Z') ? value.slice(0, -1) : value}
        />
      );
    default:
      return (
        <input
          {...common}
          placeholder={ITEM_PLACEHOLDERS[widget] ?? 'value'}
        />
      );
  }
}

