/**
 * Keyspace panel: the selected keyspace's replication settings, user-defined
 * types (fields, and the tables using them), functions (signature, return
 * type, language, body in a read-only editor) and aggregates (state and final
 * functions, state type, initial condition). Each object has Show CQL (its
 * CREATE statement in the Show CQL dialog) and Copy; the keyspace as a whole
 * has Show CQL too, and Alter keyspace (replication, durable writes) and Drop
 * keyspace (typed confirmation) unless the profile is read-only or the
 * keyspace is a system one. Sections without
 * objects say so.
 *
 * Shown in the main pane instead of the table (see App.tsx), from the info
 * button next to the keyspace in the header.
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import Editor from '@monaco-editor/react';
import { isSystemKeyspace, type AggregateInfo, type FunctionInfo, type KeyspaceObjects, type UserTypeInfo } from '@kassandra/shared';
import { getKeyspaceObjects } from '../../api/schema.js';
import { useMonacoTheme } from '../../state/appearance.js';
import { ShowCqlDialog, type ShowCqlTarget } from '../Dialogs/ShowCqlDialog.js';
import { AlterKeyspaceDialog } from '../Dialogs/AlterKeyspaceDialog.js';
import { DestructiveSchemaDialog } from '../Dialogs/DestructiveSchemaDialog.js';
import { useConnectionStatus } from '../../state/connection.js';

interface Props {
  keyspace: string;
  onClose: () => void;
}

export function KeyspacePanel({ keyspace, onClose }: Props) {
  const [cqlTarget, setCqlTarget] = useState<ShowCqlTarget | null>(null);
  const [alterOpen, setAlterOpen] = useState(false);
  const [dropOpen, setDropOpen] = useState(false);
  const readOnly = !!useConnectionStatus().data?.readOnly;
  const canAlter = !readOnly && !isSystemKeyspace(keyspace);
  const query = useQuery<KeyspaceObjects>({
    queryKey: ['schema', 'objects', keyspace],
    queryFn: () => getKeyspaceObjects(keyspace),
  });
  const showCql = (name: string, cql: string) => setCqlTarget({ name, cql });

  return (
    <section aria-label={`Keyspace ${keyspace}`} className="card space-y-6 p-6">
      <header className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold text-slate-800">
          Keyspace <span className="font-mono">{keyspace}</span>
        </h2>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setCqlTarget({ keyspace })}
            title="CREATE KEYSPACE, then its types, functions and aggregates"
            className={BUTTON_CLASS}
          >
            Show CQL
          </button>
          {canAlter && query.data && (
            <button
              type="button"
              onClick={() => setAlterOpen(true)}
              title="Change the replication or durable writes"
              className={BUTTON_CLASS}
            >
              Alter keyspace
            </button>
          )}
          {canAlter && (
            <button
              type="button"
              onClick={() => setDropOpen(true)}
              title="Delete the keyspace and everything in it"
              className="rounded border border-red-300 dark:border-red-800 bg-white px-3 py-1.5 text-sm text-red-700 dark:text-red-300 hover:bg-red-50"
            >
              Drop keyspace
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close keyspace panel"
            title="Close"
            className="rounded px-2 py-1 text-lg leading-none text-slate-500 hover:bg-slate-100 hover:text-slate-700"
          >
            ×
          </button>
        </div>
      </header>

      {query.isPending ? (
        <p className="text-sm text-slate-500">Loading…</p>
      ) : query.isError ? (
        <p className="rounded border border-red-300 dark:border-red-800 bg-red-50 px-3 py-2 text-sm text-red-800 dark:text-red-200">
          Failed to load the keyspace: {query.error.message}
        </p>
      ) : (
        <>
          <Replication objects={query.data} />
          <Section title="User-defined types" count={query.data.types.length} empty="No user-defined types in this keyspace.">
            {query.data.types.map((t) => (
              <TypeCard key={t.name} type={t} onShowCql={showCql} />
            ))}
          </Section>
          <Section title="Functions" count={query.data.functions.length} empty="No user-defined functions in this keyspace.">
            {query.data.functions.map((f) => (
              <FunctionCard key={f.signature} fn={f} onShowCql={showCql} />
            ))}
          </Section>
          <Section title="Aggregates" count={query.data.aggregates.length} empty="No user-defined aggregates in this keyspace.">
            {query.data.aggregates.map((a) => (
              <AggregateCard key={a.signature} aggregate={a} onShowCql={showCql} />
            ))}
          </Section>
        </>
      )}

      <ShowCqlDialog target={cqlTarget} onClose={() => setCqlTarget(null)} />
      <DestructiveSchemaDialog
        action={canAlter && dropOpen ? { kind: 'drop_keyspace', keyspace } : null}
        onClose={() => setDropOpen(false)}
      />
      {canAlter && alterOpen && query.data && (
        <AlterKeyspaceDialog
          open
          keyspace={keyspace}
          replication={query.data.replication}
          durableWrites={query.data.durableWrites}
          onClose={() => setAlterOpen(false)}
        />
      )}
    </section>
  );
}

/** `org.apache.cassandra.locator.NetworkTopologyStrategy` → `NetworkTopologyStrategy`. */
const shortClass = (name: string) => name.split('.').pop() ?? name;

function Replication({ objects }: { objects: KeyspaceObjects }) {
  const { class: strategy = '', ...factors } = objects.replication;
  const entries = Object.entries(factors).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return (
    <section aria-label="Replication" className="space-y-2">
      <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-600">Replication</h3>
      <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1 text-sm">
        <dt className="text-slate-500">Strategy</dt>
        <dd className="text-slate-800" title={strategy}>
          {shortClass(strategy) || '—'}
        </dd>
        {entries.map(([name, value]) => (
          <div key={name} className="contents">
            <dt className="font-mono text-xs leading-5 text-slate-500">{name}</dt>
            <dd className="text-slate-800">{value}</dd>
          </div>
        ))}
        <dt className="text-slate-500">Durable writes</dt>
        <dd className="text-slate-800">{objects.durableWrites ? 'Yes' : 'No'}</dd>
      </dl>
    </section>
  );
}

function Section({
  title,
  count,
  empty,
  children,
}: {
  title: string;
  count: number;
  empty: string;
  children: React.ReactNode;
}) {
  return (
    <section aria-label={title} className="space-y-2">
      <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-600">
        {title} <span className="font-normal text-slate-400">({count})</span>
      </h3>
      {count === 0 ? <p className="text-sm text-slate-500">{empty}</p> : <div className="space-y-3">{children}</div>}
    </section>
  );
}

type ShowCql = (name: string, cql: string) => void;

/** One object: its name, Show CQL and Copy, then its details. */
function ObjectCard({
  title,
  label,
  cql,
  onShowCql,
  children,
}: {
  title: string;
  /** Accessible name and the Show CQL dialog's title, e.g. `type shop.address`. */
  label: string;
  cql: string;
  onShowCql: ShowCql;
  children: React.ReactNode;
}) {
  const [status, setStatus] = useState<string | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(cql);
      setStatus('Copied');
    } catch {
      setStatus('Copy failed');
    }
    setTimeout(() => setStatus(null), 1500);
  };
  return (
    <article aria-label={label} className="space-y-2 rounded border border-slate-200 bg-white p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-mono text-sm font-medium text-slate-800">{title}</h4>
        <div className="flex items-center gap-2">
          {status && (
            <span role="status" className="text-xs text-slate-500">
              {status}
            </span>
          )}
          <button type="button" onClick={() => onShowCql(label, cql)} className={SMALL_BUTTON_CLASS}>
            Show CQL
          </button>
          <button type="button" onClick={() => void copy()} className={SMALL_BUTTON_CLASS}>
            Copy
          </button>
        </div>
      </div>
      {children}
    </article>
  );
}

function TypeCard({ type, onShowCql }: { type: UserTypeInfo; onShowCql: ShowCql }) {
  return (
    <ObjectCard title={type.name} label={`type ${type.keyspace}.${type.name}`} cql={type.cql} onShowCql={onShowCql}>
      <table className="text-sm">
        <thead className="sr-only">
          <tr>
            <th>Field</th>
            <th>Type</th>
          </tr>
        </thead>
        <tbody>
          {type.fields.map((f) => (
            <tr key={f.name}>
              <td className="pr-6 font-mono text-xs text-slate-800">{f.name}</td>
              <td className="font-mono text-xs text-slate-500">{f.type}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs text-slate-500">
        {type.usedBy.length > 0 ? (
          <>
            Used by <span className="font-mono">{type.usedBy.join(', ')}</span>
          </>
        ) : (
          'Not used by any table'
        )}
      </p>
    </ObjectCard>
  );
}

function FunctionCard({ fn, onShowCql }: { fn: FunctionInfo; onShowCql: ShowCql }) {
  const monacoTheme = useMonacoTheme();
  // Tall enough for the body, up to 20 lines (then it scrolls).
  const lines = Math.min(20, Math.max(1, fn.body.split('\n').length));
  return (
    <ObjectCard title={fn.signature} label={`function ${fn.keyspace}.${fn.signature}`} cql={fn.cql} onShowCql={onShowCql}>
      <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
        <Fact term="Returns" value={fn.returnType} mono />
        <Fact term="Language" value={fn.language} />
        <Fact term="On null input" value={fn.calledOnNullInput ? 'Called' : 'Returns null'} />
      </dl>
      <div className="overflow-hidden rounded border border-slate-200">
        <Editor
          height={`${lines * 19 + 12}px`}
          language={monacoLanguage(fn.language)}
          theme={monacoTheme}
          value={fn.body}
          options={{
            readOnly: true,
            domReadOnly: true,
            minimap: { enabled: false },
            scrollBeyondLastLine: false,
            fontSize: 13,
            automaticLayout: true,
            lineNumbers: 'off',
            padding: { top: 6, bottom: 6 },
            wordWrap: 'on',
          }}
        />
      </div>
    </ObjectCard>
  );
}

function AggregateCard({ aggregate, onShowCql }: { aggregate: AggregateInfo; onShowCql: ShowCql }) {
  return (
    <ObjectCard
      title={aggregate.signature}
      label={`aggregate ${aggregate.keyspace}.${aggregate.signature}`}
      cql={aggregate.cql}
      onShowCql={onShowCql}
    >
      <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
        <Fact term="State function" value={aggregate.stateFunction} mono />
        <Fact term="State type" value={aggregate.stateType} mono />
        <Fact term="Final function" value={aggregate.finalFunction ?? 'None'} mono={aggregate.finalFunction !== null} />
        <Fact
          term="Initial condition"
          value={aggregate.initialCondition ?? 'None'}
          mono={aggregate.initialCondition !== null}
        />
        <Fact term="Returns" value={aggregate.returnType} mono />
      </dl>
    </ObjectCard>
  );
}

function Fact({ term, value, mono = false }: { term: string; value: string; mono?: boolean }) {
  return (
    <div className="flex gap-1.5">
      <dt className="text-slate-500">{term}</dt>
      <dd className={`text-slate-800 ${mono ? 'font-mono text-xs leading-5' : ''}`}>{value}</dd>
    </div>
  );
}

/** Monaco's language for a UDF language (Cassandra ships Java; JavaScript was available up to 4.x). */
function monacoLanguage(language: string): string {
  const lower = language.toLowerCase();
  return lower === 'javascript' ? 'javascript' : lower === 'java' ? 'java' : 'plaintext';
}

const BUTTON_CLASS =
  'rounded border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50';
const SMALL_BUTTON_CLASS =
  'rounded border border-slate-300 bg-white px-2 py-0.5 text-xs text-slate-700 hover:bg-slate-100';
