# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

kassandra is a web-based GUI client for Apache Cassandra. It is a Node.js + React/TypeScript app that runs as a single
process: an Express server serves both the JSON API and the built React SPA on one port.

The previous Python/Streamlit implementation lives under [`legacy/`](legacy/) for reference during the rewrite. Treat it
as read-only; feature behavior should match its semantics.

## Development Commands

```bash
# Setup
npm install

# Dev (server on 8501, Vite on 5173 with /api proxy)
npm run dev

# Build all workspaces
npm run build

# Production-style run (Express serves API + client/dist)
npm start

# Type-check only
npm run typecheck

# Run unit tests (all workspaces)
npm run test

# Integration tests: starts throwaway PostgreSQL, MySQL and Firestore-emulator containers with Docker, runs
# *.integration.test.ts against them, removes them (or set KASSANDRA_TEST_POSTGRES_URL / KASSANDRA_TEST_MYSQL_URL /
# FIRESTORE_EMULATOR_HOST to use your own)
npm run test:integration

# Docker
docker build -t kassandra .
docker run -p 8501:8501 kassandra
```

Unit tests use Vitest, one config-free `test` script per workspace (`shared`, `server`, `client`); `*.integration.test.ts`
files are left out of it and need Docker (`npm run test:integration`). Client component tests (`*.test.tsx`) start with
`// @vitest-environment jsdom` and use the helpers in `client/src/test/` (`renderWithProviders`, `mockApi`, which fails
the test on any unlisted API request, `waitForQuery`, and a Monaco stand-in); see "Client tests" in CONTRIBUTING.md.
There is no linting configuration in this project.

## Architecture

npm workspaces monorepo:

```
shared/  ; TypeScript types shared by server and client (connection, schema, query, cql-types)
server/  ; Express + cassandra-driver
client/  ; React 18 + Vite + Tailwind + TanStack Query
legacy/  ; original Python/Streamlit app (reference only)
```

### Server (`server/src/`)

- `index.ts` / `app.ts`; entrypoint and Express app factory; mounts routers under `/api/*` and falls back to serving
  `client/dist/index.html` for SPA routes.
- `cassandra/state.ts`; singleton holding the active `Client` and current profile. The connection routes set it; every
  other route calls `requireSession()`.
- `cassandra/connection.ts`; connect/disconnect lifecycle, SSL, auth, execution profile.
- `cassandra/consistency.ts`; consistency level names to driver constants (`driverConsistency`), used for the
  profile's default and for `POST /api/cql`'s optional `consistency` / `serialConsistency` (the latter only for
  conditional statements, `isConditionalStatement` in shared); the response reports the levels used.
- `cassandra/trace.ts`; query traces. `trace: true` on `POST /api/cql` sets the driver's `traceQuery` and the response
  carries `traceId`; `GET /api/cql/traces/:id` reads it with `metadata.getTrace()` (`ApiOk<TraceLookup>`). Traces are
  written asynchronously, so `readTrace()` checks the `system_traces.sessions` row when the driver gives up: none is a
  404 (unknown or expired ID), one without a `duration` gets one more try and then `{ ready: false }`.
- `cassandra/schema.ts`; `system_schema` introspection (keyspaces, tables, columns).
- `cassandra/schemaObjects.ts`; the other schema objects: materialized views, user-defined types, indexes, functions
  and aggregates (`system_schema.views`, `.types`, `.indexes`, `.functions`, `.aggregates`), as the shared `ViewInfo`,
  `UserTypeInfo`, `IndexInfo`, `FunctionInfo` and `AggregateInfo`, each with its CREATE statement as `cql`.
  `GET /api/schema/keyspaces/:ks/objects` returns a keyspace's replication, views, types (with `usedBy`, the tables
  using each, directly or through another type: `typeUsage()`), functions and aggregates; the table
  schema route adds the table's `indexes` and `views`. `sortTypesByDependency()` puts each type after those it uses.
- `cassandra/describe.ts`; `CREATE KEYSPACE` / `CREATE TABLE` rebuilt from `system_schema`, laid out like
  `cqlsh DESCRIBE` (identifiers quoted only when needed, every `system_schema.tables` column but `id`/`flags` as an
  option; the text helpers are in `cqlText.ts`); served by `GET /api/schema/keyspaces/:ks/cql` (followed by the
  keyspace's types, functions and aggregates) and `.../tables/:t/cql` (followed by its indexes and views; a view's
  name gives its `CREATE MATERIALIZED VIEW`).
- `cassandra/schemaChange.ts`; runs schema changes (ALTER / TRUNCATE / DROP, built in `shared/src/schema-changes.ts`)
  one statement at a time, stopping at the first failure, then waits for schema agreement
  (`metadata.checkSchemaAgreement()`, up to the driver's `maxSchemaAgreementWaitSeconds`) and returns a
  `SchemaChangeResult` (each statement applied / failed / skipped, `schemaAgreement`). The routes
  (`PATCH|DELETE /api/schema/keyspaces/:ks`, `PATCH|DELETE .../tables/:t`, `POST .../tables/:t/truncate`) refuse
  read-only profiles and system keyspaces (`isSystemKeyspace`, shared) with 403, invalid changes with 400, and keep
  the connected profile's data in step: column metadata of dropped tables and columns is deleted, a renamed column's
  moves (`deleteTableMetadata` / `renameColumnMetadata`, in every backend), a dropped keyspace leaves the favorites.
  `POST .../tables/:t/indexes` (`buildCreateIndexCql`: secondary or SAI, on a column or KEYS / VALUES / ENTRIES /
  FULL) and `DELETE .../indexes/:name` (only the table's own index) work the same way; SAI is refused (400) unless
  `cassandra/cluster.ts` finds Cassandra 5.0+ or DSE 6.8+ in `system.local` (`supportsSai`), which
  `GET /api/schema/capabilities` also reports.
- `cassandra/repository.ts`; row CRUD using prepared statements; paging-state is base64-encoded for the wire.
  `readRows` with `withTtlWritetime` also selects `TTL`/`WRITETIME` of the columns `supportsTtlWritetime()` (shared)
  accepts and returns them as `QueryResult.meta`, one entry per row, beside the rows rather than in them.
- `export/stream.ts`; file export: `streamExport()` reads the first page before sending anything (so a bad request is
  still a JSON `{ success: false, message }`), then sets the attachment headers (`<keyspace>.<table>-<yyyy-mm-dd>.<ext>`)
  and writes each 1,000-row page through the shared row encoder as it arrives, honouring back-pressure and `maxRows`. It
  stops paging when the client disconnects, and destroys the response if a later page fails. Used by
  `POST /api/data/:ks/:t/export` (filters, `columns`, `withTtlWritetime`) and `POST /api/cql/export` (exactly one
  `SELECT`, so read-only profiles may export).
- `config/repository.ts`; `ConfigRepository`, the interface every config backend implements: domain operations (profiles, last connection, favorites, saved queries, table metadata, query history) plus `migrate()`, version, snapshot export/import and a cross-process lock. `config/repository.contract.ts` is the test suite each backend must pass. `config/registry.ts`; named backends (`file`, `sqlite`, plus `registerStorageBackend()`), `getRepository()` returns the active one.
- `config/storage.ts`; `ConfigStorage`, the key -> JSON-document layer under `DocumentRepository` (`config/documentRepository.ts`: `config` + `tables/*` + `history/*` documents, the default `file` backend, and any future document store). `config/storage.contract.ts` is its test suite.
- `config/location.ts`; where the config lives: `KASSANDRA_HOME`, else the path saved by the Configuration page in
  `~/.kassandra/.location`, else `~/.kassandra`. `config/setup.ts` holds the first-run state (decided once at startup)
  and `changeLocation()`, which copies to an empty target, migrates it and then switches.
- `config/backend.ts`; which backend is active (`KASSANDRA_STORAGE`, else the choice saved in `~/.kassandra/.backend`, else `file`), the SQLite path (`KASSANDRA_SQLITE_PATH`, else saved, else `<config dir>/kassandra.db`) and the PostgreSQL/MySQL connection (`KASSANDRA_DB_URL` plus `KASSANDRA_DB_SCHEMA`, else saved). `setup.ts#changeStorage()` switches backend, migrating the target and copying a snapshot into it if it is empty.
- `config/sqlite/`; SQLite backend (better-sqlite3 + Drizzle): `schema.ts` is the relational schema, `repository.ts` the `SqliteRepository`, and the SQL migrations live in `server/drizzle/` (generated, committed). Change the schema with `npm run db:generate -w server`, never by editing applied migration files.
- `config/sql/`; the relational backends, PostgreSQL and MySQL/MariaDB (`mysql` also covers MariaDB), on one dialect-aware layer (Kysely + pg/mysql2): `connection.ts` the connection settings and `KASSANDRA_DB_URL` parsing, `dialect.ts` what differs between the databases (pools, duplicate-key errors, ordering), `schema.ts` the Kysely table types, `migrations.ts` the migrations (one definition generating the schema for both; add an entry for every schema change, never edit a shipped one; MySQL needs varchar keys, table-level foreign keys and `if not exists` since its DDL is not transactional) and `repository.ts` the `SqlRepository`. Selected with `KASSANDRA_STORAGE=postgres|mysql` plus `KASSANDRA_DB_URL` (`postgres://user:pw@host:5432/db`, `mysql://...`; `KASSANDRA_DB_SCHEMA` for the PostgreSQL schema, default `public`), or on the Configuration page (host, port, database, user, password, TLS), which saves the connection (password included, so the file is mode 0600) in `~/.kassandra/.backend`. The password never leaves the server: `SetupInfo.sql` only has `hasPassword`, and a request without a password keeps the saved one. Its tests are the `*.integration.test.ts` files here, run for each database by `server/scripts/test-integration.mjs` (the repository contract plus database specifics, and switching from the Configuration page); `testing.ts` creates an isolated schema/database per test.
- `config/firestore/`; Firebase (Firestore) backend, a `ConfigStorage` (`storage.ts`, one document per key in one collection with the JSON as a string, `@version`/`@lock` documents, transactional lock) under `DocumentRepository`, so the file migrations apply. `connection.ts` the settings (project, service-account key, collection) and their validation. Selected with `KASSANDRA_STORAGE=firestore` plus `KASSANDRA_FIRESTORE_PROJECT|CREDENTIALS|COLLECTION`, or on the Configuration page, which saves them (key included, mode 0600) in `~/.kassandra/.backend`; the key never leaves the server (`SetupInfo.firestore` only has `hasCredentials`). `FIRESTORE_EMULATOR_HOST` redirects the SDK to an emulator. Its tests are the `*.integration.test.ts` files here (storage + repository contracts, switching from the Configuration page), run against the emulator in Docker by `server/scripts/test-integration.mjs`.
- `config/fileStorage.ts`; default backend: `${KASSANDRA_HOME ?? ~/.kassandra}/<key>.json` (`config.json`,
  `tables/*.json`, `history/*.json`) plus a plain-text `VERSION` file.
- `config/store.ts`; settings (profiles, favorites, saved queries) and column metadata on top of `ConfigStorage`. All
  functions are async and run one at a time (`config/serial.ts`) so concurrent requests cannot overwrite each other.
- `config/tables.ts`; per-table metadata documents (`tables/<connection>-<keyspace>.<table>`), naming and validation.
- `config/history.ts`; query history shared by every backend: the per-profile cap (`KASSANDRA_HISTORY_LIMIT`, default
  200), the order (newest first, ties by descending id), the opaque paging cursor, search, and the `history/<connection>`
  documents of `DocumentRepository`. The relational backends keep it in `query_history` + `query_history_params`.
  `store.ts#recordHistoryEntry()` is what the route uses: it replaces an earlier run of the same text and parameters
  (so a re-run moves to the top) and blanks parameter values when `KASSANDRA_HISTORY_VALUES=false`.
- `config/version.ts`; the running version, version comparison, and stamping storage that has no version (legacy data
  counts as `1.5.0`).
- `config/migrations/`; one `vX_Y_Z.ts` per config-shape change, registered in `index.ts`; `runMigrations()` runs at
  startup, takes the storage lock, backs everything up to `backups/<version>/` and applies those newer than the stored
  version, in order. Migrations only use `ConfigStorage` (they apply to the file backend; SQLite uses Drizzle migrations). Any change to the config layout must add a migration (see
  CONTRIBUTING.md).
- `routes/*`; one file per feature (`connection`, `schema`, `data`, `cql`, `metadata`, `savedQueries`, `history`, ...).
  `history` (`/api/history`) works on the connected profile's history; the CQL editor posts one entry when a run ends
  (not on **Next page**).

### Client (`client/src/`)

- `App.tsx`; sidebar + tabbed main panel. Reads connection status and selection from global stores.
- `state/connection.ts`; TanStack Query hook for `/api/profiles/status`.
- `state/selection.ts`; Zustand store for the active keyspace + table (a table or a materialized view).
- `state/tables.ts`; `useTableSchema()` (the `['schema', ks, t]` query the grid, forms and Table Info share) and
  `useViewDefinition()`: non-null for a materialized view, which gets no Insert tab, Edit or Delete (the data write
  routes answer 400 for a view) and shows its base table and `WHERE` clause in Table Info. The sidebar's table
  selector lists the views under a **Views** heading (`GET .../tables` returns `{ tables, views }`).
- `state/cqlConsistency.ts`; the CQL editor's consistency / serial consistency override (sessionStorage, per tab; reset
  when the tab connects to another profile). `CqlEditor` gets the profile's level from `ConnectionStatus.consistency`.
- `state/appearance.ts`; Light/Dark/System (localStorage; toggles the `dark` class on `<html>`; also picks the Monaco
  theme). The palette is `@theme` variables in `index.css` and the dark theme is a `.dark` override block there, so
  components rarely need `dark:` classes. The always-navy sidebar uses the never-overridden `ink-*` copy of the slate
  scale instead of `slate-*`.
- `api/client.ts`; typed fetch wrapper; throws `ApiError` on non-OK responses.
- `components/Sidebar/`; `ConnectionPanel`, `SchemaNavigator`.
- `components/DataGrid/`; paginated table view. When the applied filters include a column that is neither a key column
  nor indexed for that operator (`utils/allowFiltering.ts#unindexedFilters`), `AllowFilteringNote` explains the
  ALLOW FILTERING cost above the grid, with a **Create index** shortcut per column (CreateIndexDialog with the column
  and target preset; not for read-only profiles, views or system keyspaces). Dismissed per table (`state/filterHint.ts`).
- `components/Forms/`; schema-driven dynamic form (insert/update). UDT and tuple columns, and lists, sets and maps of
  them, get field-by-field editors (`fields/StructuredField.tsx`: `UdtField`, `TupleField`,
  `StructuredCollectionField`, nesting through `ValueEditor`, native types through `PrimitiveInput`), from
  `parseCqlType()` with the keyspace's types (loaded only when a column names a UDT; an undefined UDT is JSON). The
  form value stays JSON text (`fields/structured.ts` converts it to and from the editors' drafts; empty fields are
  `null`). `utils/cqlLiteral.ts` writes the INSERT / UPDATE literals from the type tree (`valueToCqlLiteral(value,
  type, types)`: UDTs `{street: 'Main', zip: 1}` with field names quoted when needed, tuples `(1, 'a')`, sets `{...}`);
  UpdateForm sets only the changed fields of a non-frozen UDT (`SET home.street = ...`), frozen UDTs and tuples are
  replaced whole. The grid shows UDT and tuple cells as cqlsh does (`formatStructuredValue` in `utils/format.ts`).
  `state/udtTypes.ts` (`useUdtTypes`) loads the keyspace's types for the forms, the CQL and the grid.
- `components/TableInfo/`; column metadata panel, with the table's indexes (kind, target, options; indexed columns
  are marked) and the materialized views built on it (`IndexesAndViews.tsx`; a view's link opens it in the data
  browser through `onBrowse`), or a view's definition. Its Indexes section has **Create index**
  (`Dialogs/CreateIndexDialog.tsx`: column, collection target, SAI first where `GET /api/schema/capabilities` says the
  cluster supports it, suggested name, preview from `buildCreateIndexCql`; `initialColumn` presets the column) and
  **Drop** per index (`DropIndexDialog`, a confirmation); both reload the table's schema. **Alter table** (not for read-only profiles, views or system
  keyspaces) opens `Dialogs/AlterTableDialog.tsx`: add / drop / rename columns and change the options (prefilled from
  the schema's `options`), a preview of `planAlterTable()` steps that disables Apply while one is invalid, and a report
  of each statement after Apply. `Dialogs/tableForm.ts` holds the type pickers shared with the create table dialog.
  **Truncate** / **Drop table** here and **Drop keyspace** in the keyspace panel (same conditions) open
  `Dialogs/DestructiveSchemaDialog.tsx`: it says what is lost, shows the statement, and confirms (button or Enter) only
  once the exact name is typed; afterwards the rows or sidebar lists reload and the dropped object is deselected when
  the dialog closes.
- `components/KeyspaceInfo/`; `KeyspacePanel`, opened from the info button next to the keyspace in the header and
  shown in the main pane until the selection changes: replication, types (with the tables using them), functions
  (body in a read-only Monaco view) and aggregates from `GET /api/schema/keyspaces/:ks/objects`, each with Show CQL
  (`ShowCqlDialog` also takes a `{ name, cql }` target) and Copy. **Alter keyspace** (not for read-only profiles or
  system keyspaces) opens `Dialogs/AlterKeyspaceDialog.tsx`, filled in with the current replication and durable
  writes, sending only what changed, and saying what the cluster needs after a replication change (repair, rebuild
  for a new datacenter, cleanup). `Dialogs/ReplicationFields.tsx` holds the replication controls it shares with the
  create keyspace dialog.
- `components/Configuration/`; Configuration page (config location); shown instead of the app on the first run, and from
  the gear in the sidebar footer.
- `components/CqlEditor/`; Monaco-based raw CQL editor. The **Enable Tracing** switch (a checkbox item in the ⋯ menu
  when narrow; not remembered) traces every statement of a run and its Next page; the report links each trace and
  `CqlTrace` shows one under the results (TanStack Query on `GET /api/cql/traces/:id`, Retry while "not ready yet").
  `utils/trace.ts` groups the events by node, times the steps, marks slow ones and writes the "Copy as text" form.
- `components/ExportMenu.tsx`; the **Export** menu beside `CopyBar` in the data grid and the CQL results (format, row
  limit, rows received so far, **Cancel**). `api/export.ts#fetchExport()` streams the file from the export routes,
  counting rows with `createRowCounter()` (shared) and aborting on cancel, and `saveFile()` downloads it under the
  server's name. Tests stream files with `streamedFile()` and capture downloads with `captureDownloads()` (`client/src/test/`).

### Important Patterns

- **Schema-driven UI**; all forms/grids are generated from `TableSchema` at runtime; no hardcoded column definitions.
- **Prepared statements**; all CRUD uses `cassandra-driver` parameter binding. The legacy Python code had a
  SQL-injection bug in UPDATE; the rewrite must use binding everywhere.
- **Paging state**; Cassandra's opaque `pageState` (Buffer) is base64-encoded as `pagingState` in `QueryResult` so the
  client can pass it back unchanged.
- **Single process**; in dev, Vite proxies `/api`; in prod, Express serves both. `client/dist` is colocated under
  `app/client/dist` in the Docker image.
- **Type contract**; `shared/` is the single source of truth for cross-process shapes. Server and client both import
  from `@kassandra/shared`.
- **DDL builders**; `shared/src/create-table.ts` (`buildCreateTableCql`) and `shared/src/schema-changes.ts` (ALTER
  TABLE / ALTER KEYSPACE / TRUNCATE / DROP TABLE / DROP KEYSPACE, and `replicationCql()`, which the server's
  CREATE KEYSPACE uses too) build the statements the server runs and the client previews. DDL takes no bind markers, so
  names are always quoted as given and everything else is validated, throwing `CqlBuildError` (a 400) with a readable
  message. `planAlterTable()` checks each ALTER TABLE change in order against the current `TableSchema`, one
  statement or error per change.
- **CQL type trees**; `parseCqlType(type, types)` in `shared/src/types/cql-types.ts` turns a column's type string into a
  `CqlTypeNode` tree (primitive, list, set, map, tuple, udt, unknown) for the forms to walk, resolving UDT names (and
  the UDTs nested in their fields) with the keyspace's types (`KeyspaceObjects.types`). Each node says whether it is
  `frozen` (tuples always are); `unknown` (an unknown UDT name, `vector`, a custom type, a string that doesn't parse)
  is what the forms edit as JSON. `cqlTypeToString()` writes a tree back.
- **Row encoding**; `shared/src/row-encoding.ts` turns rows into MD, CSV, TSV, JSON or NDJSON text, for the copy
  buttons (`CopyBar`) and file export alike. `createRowEncoder()` streams (`header()`, `rows(batch)` per batch,
  `footer()`), and any batching gives the same text as the one-shot `encodeRows()`. `withMetaColumns()` adds the
  `<column>.ttl` / `<column>.writetime` columns for Copy and export alike.
