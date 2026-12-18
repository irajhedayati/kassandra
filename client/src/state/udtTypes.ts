/**
 * The user-defined types a table's columns need: the keyspace's types
 * (`GET /api/schema/keyspaces/:ks/objects`, the same query as the keyspace
 * panel), loaded only when a column names a UDT, so tables without UDTs make
 * no request. The forms, the CQL they generate and the grid's cells resolve
 * UDT names with them (see parseCqlType in @kassandra/shared).
 */
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { parseCqlType, type CqlTypeNode, type TableSchema, type UdtDefinition } from '@kassandra/shared';
import { getKeyspaceObjects } from '../api/schema.js';

/** Whether `node`, or a part of it, names a UDT that wasn't resolved. */
export function namesUnknownUdt(node: CqlTypeNode): boolean {
  switch (node.kind) {
    case 'unknown':
      return node.reason.startsWith('Unknown type');
    case 'list':
    case 'set':
      return namesUnknownUdt(node.element);
    case 'map':
      return namesUnknownUdt(node.key) || namesUnknownUdt(node.value);
    case 'tuple':
      return node.elements.some(namesUnknownUdt);
    case 'udt':
      return node.fields.some((f) => namesUnknownUdt(f.type));
    default:
      return false;
  }
}

export interface UdtTypes {
  /** The keyspace's types; empty until loaded, or when none is needed or they can't be loaded. */
  types: readonly UdtDefinition[];
  /** A column names a UDT, so the types are needed. */
  needed: boolean;
  /** They are needed and still loading. */
  pending: boolean;
}

const NONE: readonly UdtDefinition[] = [];

export function useUdtTypes(schema: Pick<TableSchema, 'keyspace' | 'columns'> | undefined): UdtTypes {
  const needed = useMemo(
    () => !!schema && schema.columns.some((c) => namesUnknownUdt(parseCqlType(c.cql_type))),
    [schema],
  );
  const query = useQuery({
    queryKey: ['schema', 'objects', schema?.keyspace],
    queryFn: () => getKeyspaceObjects(schema!.keyspace),
    enabled: needed,
  });
  return { types: query.data?.types ?? NONE, needed, pending: needed && query.isPending };
}
