/**
 * Alter a keyspace (CQL ALTER KEYSPACE): its replication and durable writes,
 * filled in with their current values, with the same controls as the create
 * keyspace dialog (datacenter names suggested). Only what is changed is sent.
 *
 * Changing the replication doesn't move existing data, so the dialog says what
 * the cluster then needs: a repair before reading at the new consistency (a
 * rebuild on the nodes of a new datacenter), and a cleanup after lowering a
 * replication factor. The preview comes from the same builder the server runs.
 */
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faCircleQuestion } from '@fortawesome/free-solid-svg-icons';
import { buildAlterKeyspaceCql, type AlterKeyspaceRequest, type SchemaChangeResult } from '@kassandra/shared';
import { alterKeyspace } from '../../api/schema.js';
import { useEnterToConfirm } from '../../utils/useEnterToConfirm.js';
import { ReplicationFields, toReplicationSettings, type ReplicationDraft } from './ReplicationFields.js';

interface Props {
  open: boolean;
  keyspace: string;
  /** The current replication map, e.g. `{ class: '...NetworkTopologyStrategy', dc1: '3' }`. */
  replication: Record<string, string>;
  durableWrites: boolean;
  onClose: () => void;
}

const DOCS_URL = 'https://cassandra.apache.org/doc/latest/cassandra/developing/cql/ddl.html#alter-keyspace-statement';

const shortClass = (name: string) => name.split('.').pop() ?? name;

/** The controls' starting point from the current replication map; `supported` is false for other strategies. */
function draftFrom(replication: Record<string, string>): { draft: ReplicationDraft; supported: boolean } {
  const { class: cls = '', ...rest } = replication;
  const strategy = shortClass(cls);
  if (strategy === 'SimpleStrategy') {
    const rf = Number(rest['replication_factor']);
    return {
      draft: { strategy, replicationFactor: Number.isFinite(rf) ? rf : 1, dcs: [{ name: '', replicas: 3 }] },
      supported: true,
    };
  }
  const dcs = Object.entries(rest)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, n]) => ({ name, replicas: Number(n) }));
  return {
    draft: {
      strategy: 'NetworkTopologyStrategy',
      replicationFactor: 1,
      dcs: strategy === 'NetworkTopologyStrategy' && dcs.length > 0 ? dcs : [{ name: '', replicas: 3 }],
    },
    supported: strategy === 'NetworkTopologyStrategy',
  };
}

/** Replicas per datacenter (`*` for SimpleStrategy's whole cluster). */
function replicasOf(draft: ReplicationDraft): Map<string, number> {
  const settings = toReplicationSettings(draft);
  return settings.strategy === 'SimpleStrategy'
    ? new Map([['*', settings.replicationFactor ?? 0]])
    : new Map(Object.entries(settings.datacenters ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

const sameReplication = (a: ReplicationDraft, b: ReplicationDraft) =>
  a.strategy === b.strategy && JSON.stringify([...replicasOf(a)]) === JSON.stringify([...replicasOf(b)]);

/** What the cluster needs after the replication changed from `before` to `after`. */
function replicationAdvice(before: ReplicationDraft, after: ReplicationDraft): string[] {
  const was = replicasOf(before);
  const now = replicasOf(after);
  const advice = [
    'Changing the replication does not copy existing data to new replicas: run a full repair (nodetool repair -full) on each node before reading at the new consistency level.',
  ];
  if (after.strategy === 'NetworkTopologyStrategy' && before.strategy === 'NetworkTopologyStrategy') {
    const added = [...now.keys()].filter((dc) => !was.has(dc));
    const source = [...was.keys()][0];
    if (added.length > 0) {
      advice.push(
        `For the new datacenter${added.length > 1 ? 's' : ''} ${added.join(', ')}, run nodetool rebuild${source ? ` -- ${source}` : ''} on each of ${added.length > 1 ? 'their' : 'its'} nodes instead, to stream the data from an existing datacenter.`,
      );
    }
  }
  const lowered =
    [...was].some(([dc, n]) => (now.get(dc) ?? 0) < n) || (before.strategy !== after.strategy && was.size > 0);
  if (lowered) {
    advice.push('Where replicas were removed, run nodetool cleanup on each node to delete the data it no longer owns.');
  }
  return advice;
}

export function AlterKeyspaceDialog({ open, keyspace, replication, durableWrites: currentDurable, onClose }: Props) {
  const queryClient = useQueryClient();
  const { draft: initial, supported } = draftFrom(replication);
  const [draft, setDraft] = useState<ReplicationDraft>(initial);
  const [durableWrites, setDurableWrites] = useState(currentDurable);
  const [showHelp, setShowHelp] = useState(false);
  const [result, setResult] = useState<SchemaChangeResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const replicationChanged = !sameReplication(draft, initial);
  const request: AlterKeyspaceRequest = {
    ...(replicationChanged ? { replication: toReplicationSettings(draft) } : {}),
    ...(durableWrites !== currentDurable ? { durableWrites } : {}),
  };
  const changed = Object.keys(request).length > 0;
  let preview = '';
  let invalid: string | null = null;
  if (changed) {
    try {
      preview = `${buildAlterKeyspaceCql(keyspace, request)};`;
    } catch (err) {
      invalid = err instanceof Error ? err.message : String(err);
    }
  }

  const mutation = useMutation({
    mutationFn: () => alterKeyspace(keyspace, request),
    onSuccess: async (res) => {
      setResult(res);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['schema', 'objects', keyspace] }),
        queryClient.invalidateQueries({ queryKey: ['schemaCql'] }),
      ]);
    },
    onError: (err: unknown) => setError(err instanceof Error ? err.message : String(err)),
  });

  const canApply = changed && invalid === null && !mutation.isPending && result === null;
  const apply = () => {
    if (!canApply) return;
    setError(null);
    mutation.mutate();
  };

  function handleClose() {
    setDraft(initial);
    setDurableWrites(currentDurable);
    setShowHelp(false);
    setResult(null);
    setError(null);
    mutation.reset();
    onClose();
  }

  useEnterToConfirm(open, apply);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0d243a]/40 dark:bg-black/60 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="alter-keyspace-title"
        className="max-h-full w-full max-w-lg overflow-y-auto rounded bg-white p-6 shadow-lg"
      >
        <div className="flex items-center justify-between">
          <h2 id="alter-keyspace-title" className="text-lg font-semibold text-slate-900">
            Alter keyspace <span className="font-mono text-base text-slate-500">{keyspace}</span>
          </h2>
          <button
            type="button"
            onClick={() => setShowHelp((v) => !v)}
            aria-label="Show help"
            aria-expanded={showHelp}
            title="Help"
            className={`text-lg transition ${showHelp ? 'text-blue-600 dark:text-blue-400' : 'text-slate-400 hover:text-blue-600'}`}
          >
            <FontAwesomeIcon icon={faCircleQuestion} />
          </button>
        </div>

        {showHelp && (
          <div className="mt-3 space-y-2 rounded border border-blue-200 dark:border-blue-800 bg-blue-50 p-3 text-xs text-slate-700">
            <p>
              The fields start at the keyspace's current settings; only what you change is altered.
            </p>
            <p>
              <strong>Replication</strong>: SimpleStrategy has one replication factor for the whole cluster;
              NetworkTopologyStrategy sets the replicas of each datacenter (names must match the cluster exactly;
              known ones are suggested).
            </p>
            <p>
              Cassandra applies a new replication to the schema at once, but existing data stays where it is until
              a repair copies it to the new replicas (or <code>nodetool rebuild</code> streams it to a new
              datacenter). Until then, reads at the new consistency level can miss data. After lowering a factor,{' '}
              <code>nodetool cleanup</code> frees the space.
            </p>
            <p>
              <strong>Durable writes</strong>: when off, writes skip the commit log and can be lost if a node crashes.
            </p>
            <p>
              <a href={DOCS_URL} target="_blank" rel="noreferrer" className="text-blue-700 dark:text-blue-300 underline">
                ALTER KEYSPACE reference
              </a>
            </p>
          </div>
        )}

        {result ? (
          <section aria-label="Result" className="mt-4 space-y-2 text-sm">
            {!result.success ? (
              <p className="rounded border border-red-300 dark:border-red-800 bg-red-50 px-3 py-2 text-red-800 dark:text-red-200">
                {result.message}
              </p>
            ) : (
              <>
                <p className="text-green-700 dark:text-green-300">The keyspace was altered.</p>
                {!result.schemaAgreement && result.message && (
                  <p className="rounded border border-amber-200 dark:border-amber-900 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
                    {result.message}
                  </p>
                )}
              </>
            )}
            <pre className="overflow-x-auto rounded border border-slate-200 bg-slate-50 p-3 font-mono text-xs text-slate-800">
              {result.statements.map((s) => `${s.cql};`).join('\n')}
            </pre>
          </section>
        ) : (
          <div className="mt-4 space-y-4">
            {!supported && (
              <p className="rounded border border-amber-200 dark:border-amber-900 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
                This keyspace uses {shortClass(replication['class'] ?? 'another strategy')}; Kassandra can set
                SimpleStrategy or NetworkTopologyStrategy instead.
              </p>
            )}
            <ReplicationFields draft={draft} onChange={setDraft} enabled={open} />
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={durableWrites} onChange={(e) => setDurableWrites(e.target.checked)} />
              Durable writes
            </label>

            {replicationChanged && invalid === null && (
              <div
                role="note"
                aria-label="After changing the replication"
                className="space-y-1 rounded border border-amber-200 dark:border-amber-900 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:text-amber-200"
              >
                {replicationAdvice(initial, draft).map((line) => (
                  <p key={line}>{line}</p>
                ))}
              </div>
            )}

            <div>
              <h3 className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">CQL preview</h3>
              {!changed ? (
                <p className="text-sm text-slate-500">No changes yet.</p>
              ) : invalid ? (
                <p className="rounded border border-amber-200 dark:border-amber-900 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
                  {invalid}
                </p>
              ) : (
                <pre className="overflow-x-auto rounded border border-slate-200 bg-slate-50 p-3 font-mono text-xs text-slate-800">
                  {preview}
                </pre>
              )}
            </div>
          </div>
        )}

        {error && (
          <div className="mt-3 rounded border border-red-200 dark:border-red-900 bg-red-50 px-3 py-2 text-sm text-red-700 dark:text-red-300">
            {error}
          </div>
        )}

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={handleClose}
            className="rounded border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-50"
          >
            {result ? 'Close' : 'Cancel'}
          </button>
          {!result && (
            <button
              type="button"
              onClick={apply}
              disabled={!canApply}
              className="rounded bg-blue-600 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-blue-400"
            >
              {mutation.isPending ? 'Applying…' : 'Apply'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
