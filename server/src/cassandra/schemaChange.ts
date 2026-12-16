/**
 * Running schema changes (ALTER, TRUNCATE, DROP): the statements one at a
 * time, in order, stopping at the first that fails (the rest are reported as
 * skipped), then waiting for the nodes to agree on the new schema.
 *
 * The driver already waits for schema agreement after each DDL statement, up
 * to `protocolOptions.maxSchemaAgreementWaitSeconds` (10 s by default). This
 * checks again with `metadata.checkSchemaAgreement()`, every 500 ms up to that
 * same limit, and reports in `schemaAgreement` / `message` when the cluster
 * didn't agree in time: the change is made, but not every node sees it yet.
 */
import type { Client as CassandraClient } from 'cassandra-driver';
import type { SchemaChangeResult, SchemaStatementResult } from '@kassandra/shared';

const DEFAULT_AGREEMENT_WAIT_SECONDS = 10;
const AGREEMENT_POLL_MS = 500;

type AgreementClient = Pick<CassandraClient, 'execute'> & {
  options?: { protocolOptions?: { maxSchemaAgreementWaitSeconds?: number } };
  // Present at runtime, missing from the driver's typings.
  metadata: { checkSchemaAgreement?: () => Promise<boolean> };
};

/** Whether the nodes agree on the schema, waiting up to the driver's agreement limit for them to. */
export async function awaitSchemaAgreement(client: AgreementClient): Promise<boolean> {
  const check = client.metadata.checkSchemaAgreement?.bind(client.metadata);
  if (!check) return true;
  const waitMs =
    (client.options?.protocolOptions?.maxSchemaAgreementWaitSeconds ?? DEFAULT_AGREEMENT_WAIT_SECONDS) * 1000;
  const deadline = Date.now() + waitMs;
  for (;;) {
    if (await check()) return true;
    if (Date.now() + AGREEMENT_POLL_MS > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, AGREEMENT_POLL_MS));
  }
}

/**
 * Run `statements` in order. `onApplied(i)` runs after statement `i`
 * succeeds (to keep Kassandra's own data in step); its errors are logged,
 * not reported, since the schema change itself was made.
 */
export async function runSchemaChange(
  client: CassandraClient,
  statements: string[],
  onApplied: (index: number) => Promise<void> = async () => {},
): Promise<SchemaChangeResult> {
  const results: SchemaStatementResult[] = statements.map((cql) => ({ cql, status: 'skipped' }));
  let failure: string | null = null;
  for (const [i, cql] of statements.entries()) {
    try {
      await client.execute(cql);
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err);
      results[i] = { cql, status: 'failed', error: failure };
      break;
    }
    results[i] = { cql, status: 'applied' };
    try {
      await onApplied(i);
    } catch (err) {
      console.warn('[kassandra] schema changed, but its column metadata could not be updated:', err);
    }
  }

  const applied = results.some((r) => r.status === 'applied');
  const schemaAgreement = applied ? await awaitSchemaAgreement(client as unknown as AgreementClient) : true;
  const waited =
    ((client as unknown as AgreementClient).options?.protocolOptions?.maxSchemaAgreementWaitSeconds ??
      DEFAULT_AGREEMENT_WAIT_SECONDS);
  const message =
    failure !== null
      ? failure
      : schemaAgreement
        ? undefined
        : `The change was made, but the nodes didn't agree on the schema within ${waited} s: some may not see it yet (nodetool describecluster lists their schema versions).`;
  return {
    success: failure === null,
    statements: results,
    schemaAgreement,
    ...(message === undefined ? {} : { message }),
  };
}
