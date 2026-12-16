/**
 * Table Info's Indexes and Views sections: the table's secondary indexes
 * (name, kind, target column and collection part, options) and the
 * materialized views built on it, each a link that opens the view in the
 * data browser. `indexedColumns` gives the column list its "indexed" marker.
 */
import type { IndexImplementation, IndexInfo, ViewInfo } from '@kassandra/shared';

const KIND_LABEL: Record<IndexImplementation, string> = {
  secondary: 'Secondary',
  sai: 'SAI',
  sasi: 'SASI',
  custom: 'Custom',
};

/** `org.apache.cassandra.index.sasi.SASIIndex` → `SASIIndex`. */
const shortClass = (name: string) => name.split('.').pop() ?? name;

/** How an index reads in a sentence or tooltip: `orders_status (SAI)`. */
export const describeIndex = (index: IndexInfo) => `${index.name} (${KIND_LABEL[index.implementation]})`;

/** Column name → the indexes on it. */
export function indexedColumns(indexes: IndexInfo[]): Map<string, IndexInfo[]> {
  const byColumn = new Map<string, IndexInfo[]>();
  for (const index of indexes) byColumn.set(index.column, [...(byColumn.get(index.column) ?? []), index]);
  return byColumn;
}

/** The "indexed" marker of a column in the column list. */
export function IndexedMarker({ indexes }: { indexes: IndexInfo[] }) {
  return (
    <span
      title={`Indexed by ${indexes.map(describeIndex).join(', ')}`}
      className="ml-2 rounded border border-blue-200 dark:border-blue-800 bg-blue-50 px-1.5 py-0.5 font-sans text-xs text-blue-800 dark:text-blue-200"
    >
      indexed
    </span>
  );
}

export function TableIndexes({ indexes }: { indexes: IndexInfo[] }) {
  return (
    <section aria-label="Indexes" className="mt-6 space-y-2">
      <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-600">
        Indexes <span className="font-normal text-slate-400">({indexes.length})</span>
      </h3>
      {indexes.length === 0 ? (
        <p className="text-sm text-slate-500">This table has no secondary indexes.</p>
      ) : (
        <div className="overflow-x-auto rounded border border-slate-200 bg-white">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase text-slate-600">
              <tr>
                <th className="px-3 py-2 font-semibold">Name</th>
                <th className="px-3 py-2 font-semibold">Kind</th>
                <th className="px-3 py-2 font-semibold">Target</th>
                <th className="px-3 py-2 font-semibold">Options</th>
              </tr>
            </thead>
            <tbody>
              {indexes.map((index) => {
                const options = Object.entries(index.options);
                return (
                  <tr key={index.name} className="border-t border-slate-200 align-top">
                    <td className="px-3 py-2 font-mono">{index.name}</td>
                    <td className="px-3 py-2">
                      {KIND_LABEL[index.implementation]}
                      {index.implementation === 'custom' && index.className && (
                        <span title={index.className} className="ml-1.5 font-mono text-xs text-slate-500">
                          {shortClass(index.className)}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <span className="font-mono">{index.column}</span>
                      {index.targetType && (
                        <span
                          title={`Indexes the ${index.targetType} of the collection`}
                          className="ml-2 rounded border border-slate-300 px-1.5 py-0.5 text-xs text-slate-600"
                        >
                          {index.targetType.toUpperCase()}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 font-mono text-xs text-slate-600">
                      {options.length === 0
                        ? '—'
                        : options.map(([name, value]) => (
                            <div key={name}>
                              {name} = {value}
                            </div>
                          ))}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function TableViews({ views, onBrowse }: { views: ViewInfo[]; onBrowse: (view: string) => void }) {
  return (
    <section aria-label="Materialized views" className="mt-6 space-y-2">
      <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-600">
        Materialized views <span className="font-normal text-slate-400">({views.length})</span>
      </h3>
      {views.length === 0 ? (
        <p className="text-sm text-slate-500">No materialized views are built on this table.</p>
      ) : (
        <ul className="space-y-1.5 text-sm">
          {views.map((view) => (
            <li key={view.name}>
              <button
                type="button"
                onClick={() => onBrowse(view.name)}
                title={`Open ${view.name} in the data browser`}
                className="font-mono font-medium text-blue-700 dark:text-blue-300 underline-offset-2 hover:underline"
              >
                {view.name}
              </button>
              {view.whereClause && (
                <span className="ml-2 font-mono text-xs text-slate-500">WHERE {view.whereClause}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
