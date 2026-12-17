/**
 * The replication controls of the create and alter keyspace dialogs: the
 * strategy, then the replication factor (SimpleStrategy) or the replicas of
 * each datacenter (NetworkTopologyStrategy), with the cluster's datacenters
 * suggested by name.
 */
import { useId } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faPlus, faTrash } from '@fortawesome/free-solid-svg-icons';
import type { ReplicationSettings, ReplicationStrategy } from '@kassandra/shared';
import { listDatacenters } from '../../api/connection.js';
import { OptionDropdown, type DropdownOption } from '../OptionDropdown.js';

export interface DcRow {
  name: string;
  replicas: number;
}

/** What the controls hold; `toReplicationSettings` turns it into the request's replication. */
export interface ReplicationDraft {
  strategy: ReplicationStrategy;
  replicationFactor: number;
  dcs: DcRow[];
}

export const STRATEGY_OPTIONS: DropdownOption<ReplicationStrategy>[] = [
  {
    value: 'SimpleStrategy',
    label: 'SimpleStrategy',
    helperText: 'One replication factor for the whole cluster; development or single datacenter',
  },
  {
    value: 'NetworkTopologyStrategy',
    label: 'NetworkTopologyStrategy',
    helperText: 'Replicas per datacenter; recommended for production',
  },
];

const inputClass =
  'w-full rounded border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20';

/** The replication of the request: the datacenters with a name, for NetworkTopologyStrategy. */
export function toReplicationSettings(draft: ReplicationDraft): ReplicationSettings {
  return draft.strategy === 'SimpleStrategy'
    ? { strategy: 'SimpleStrategy', replicationFactor: draft.replicationFactor }
    : {
        strategy: 'NetworkTopologyStrategy',
        datacenters: Object.fromEntries(draft.dcs.filter((d) => d.name.trim()).map((d) => [d.name.trim(), d.replicas])),
      };
}

export function ReplicationFields({
  draft,
  onChange,
  enabled,
}: {
  draft: ReplicationDraft;
  onChange: (draft: ReplicationDraft) => void;
  /** Whether the dialog is open (the datacenter suggestions are fetched only then). */
  enabled: boolean;
}) {
  const listId = useId();
  const datacentersQuery = useQuery({
    queryKey: ['connection', 'datacenters'],
    queryFn: listDatacenters,
    enabled,
    retry: false,
  });
  const knownDcs = datacentersQuery.data?.datacenters ?? [];
  const set = (patch: Partial<ReplicationDraft>) => onChange({ ...draft, ...patch });
  const updateDc = (i: number, patch: Partial<DcRow>) =>
    set({ dcs: draft.dcs.map((r, idx) => (idx === i ? { ...r, ...patch } : r)) });

  return (
    <>
      <div>
        <label className="mb-1 block text-sm font-medium text-slate-700">Replication strategy</label>
        <OptionDropdown
          label="Replication strategy"
          value={draft.strategy}
          options={STRATEGY_OPTIONS}
          onChange={(strategy) => set({ strategy })}
          buttonClassName="w-full px-3 py-2"
          listClassName="w-auto"
        />
      </div>

      {draft.strategy === 'SimpleStrategy' ? (
        <div>
          <label className="mb-1 block text-sm font-medium text-slate-700" htmlFor={`${listId}-rf`}>
            Replication factor
          </label>
          <input
            id={`${listId}-rf`}
            type="number"
            min={1}
            className={inputClass}
            value={draft.replicationFactor}
            onChange={(e) => set({ replicationFactor: Number(e.target.value) })}
          />
        </div>
      ) : (
        <div>
          <label className="mb-1 block text-sm font-medium text-slate-700">Replicas per datacenter</label>
          <datalist id={listId}>
            {knownDcs.map((dc) => (
              <option key={dc} value={dc} />
            ))}
          </datalist>
          <div className="space-y-2">
            {draft.dcs.map((row, i) => (
              <div key={i} className="flex items-center gap-2">
                <input
                  className={inputClass}
                  list={listId}
                  placeholder="datacenter name"
                  aria-label={`Datacenter ${i + 1}`}
                  value={row.name}
                  onChange={(e) => updateDc(i, { name: e.target.value })}
                />
                <input
                  type="number"
                  min={1}
                  aria-label={`Replicas in datacenter ${i + 1}`}
                  className={`${inputClass} w-24`}
                  value={row.replicas}
                  onChange={(e) => updateDc(i, { replicas: Number(e.target.value) })}
                />
                <button
                  type="button"
                  onClick={() => set({ dcs: draft.dcs.filter((_, idx) => idx !== i) })}
                  disabled={draft.dcs.length === 1}
                  aria-label="Remove datacenter"
                  className="text-slate-400 hover:text-red-600 disabled:opacity-40"
                >
                  <FontAwesomeIcon icon={faTrash} />
                </button>
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={() => set({ dcs: [...draft.dcs, { name: '', replicas: 3 }] })}
            className="mt-2 flex items-center gap-1.5 text-xs text-blue-600 dark:text-blue-400 hover:underline"
          >
            <FontAwesomeIcon icon={faPlus} /> Add datacenter
          </button>
        </div>
      )}
    </>
  );
}
