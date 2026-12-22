# Kassandra: Quick Start

## Overview

Kassandra is a web-based graphical client for Apache Cassandra clusters. The current application uses a React and
TypeScript frontend with a Node.js, Express, and TypeScript backend. It lets you browse data and schemas, manage
connection profiles, generate CQL from forms, and execute queries.

The previous Python/Streamlit implementation is kept in [`../legacy`](../legacy) for reference. Python, uv, and
Streamlit are no longer needed to run the current application.

## Features

- **Connection management**: Create, edit, delete, and import profiles with authentication, SSL, consistency,
  timeout, and protocol version settings. Connect, stop a slow attempt, or reconnect at any time.
- **Read-only profiles**: Browse a production cluster safely; the server runs only `SELECT`, `USE` and `LIST`
  statements and refuses row and schema changes.
- **Per-tab connections**: Each browser tab has its own connection, so you can work with several clusters at once.
- **Datacenter-aware routing**: Prefer a local datacenter and fall back to remote ones only when needed. Datacenter
  names autocomplete from the connected cluster, and an unknown name is rejected with the list of valid ones.
- **Schema explorer**: Search keyspaces, tables and materialized views, refresh schema lists, and favorite keyspaces.
- **Materialized views**: Browse views like tables (read-only), and see each view's base table and `WHERE` clause.
- **Keyspace panel**: See a keyspace's replication, user-defined types (and the tables using them), functions and
  aggregates, each with its CQL.
- **Show CQL**: See the `CREATE` statements of a table (with its indexes and views), a view, or a keyspace (with its
  types, functions and aggregates), laid out like `cqlsh DESCRIBE`; copy them or open them in the CQL editor.
- **Keyspace and table creation**: Create keyspaces and tables from guided dialogs with validation, built-in help, and a
  live CQL preview.
- **Schema changes**: Alter tables (add, drop and rename columns, change options) and keyspaces (replication, durable
  writes); truncate and drop tables and keyspaces after typing their name.
- **Indexes**: See a table's indexes, create secondary or SAI indexes (on collections too), drop them, and get a hint
  with a shortcut when a filter needs `ALLOW FILTERING`.
- **Data browser**: Browse paginated rows, apply column filters (including map keys and values), sort and filter the
  loaded page, copy rows as MD, CSV, TSV, or JSON, export the whole table or filtered view to a file, and open
  individual records in a details dialog.
- **TTL and write time**: See when each cell was written and when it expires, in the grid and the row details, and
  include them when copying or exporting.
- **Export to a file**: Download a whole table, a filtered view, or a query's result as CSV, TSV, JSON, or NDJSON,
  streamed page by page from the server, with an optional row limit.
- **Schema-driven forms**: Generate INSERT and UPDATE statements for review and execution in the CQL editor, with
  type-aware inputs, entry-by-entry editors for map, list, and set columns, and field-by-field editors for user-defined
  types and tuples.
- **Record deletion**: Delete a selected row after confirmation.
- **Prepared statements**: Values are always bound as parameters, never pasted into the CQL text.
- **CQL editor**: Write queries with syntax highlighting and completion, run several `;`-separated statements one by
  one with a per-statement report, page through results, copy or export them, and see when they ran and how long they
  took.
- **Consistency per query**: Run a query at another consistency level, or another serial consistency for lightweight
  transactions, without editing the profile.
- **Query tracing**: Trace a run and see each statement's coordinator, duration, and the steps on every node.
- **Query history**: Every run of the editor is kept per connection profile; search it, reopen a query with its
  parameters, or save it.
- **CQL formatting**: Reformat a query for readability with one click.
- **Saved parametrized queries**: Use `:name` placeholders bound as typed parameters, and save, reopen, edit, import,
  and export queries.
- **Keyboard shortcuts**: Open the keyspace and table selectors, run queries, delete rows, and confirm dialogs from the
  keyboard; press `/` for the list.
- **Column customization**: Configure hidden columns, JSON and enum fields, and rich per-key schemas for map columns,
  and import them from another table.
- **Configuration storage**: Keep profiles, saved queries, and column settings in JSON files, SQLite, PostgreSQL,
  MySQL/MariaDB, or Firebase (Firestore), so a team can share one configuration.
- **Automatic upgrades**: Older configurations are backed up and migrated when Kassandra starts.
- **Appearance**: Light, Dark, or System theme.
- **Deployment**: Run from source, in Docker or Docker Compose, or on Kubernetes with the Helm chart.

The bottom of the application sidebar shows the version of the running frontend build and a **What's new** link to the
release notes. The gear icon next to it opens the [Configuration page](#configuration).

## Installation

### Prerequisites

- Node.js 26 or newer and npm for running from source.
- A running Cassandra cluster reachable from the Kassandra server.
- Docker if you prefer running the application in a container.

### Run from source

1. Clone the repository and install dependencies:

   ```bash
   git clone https://github.com/irajhedayati/kassandra.git
   cd kassandra
   npm install
   ```

2. Build the application and start it:

   ```bash
   npm run build
   npm start
   ```

3. Open [http://127.0.0.1:8501](http://127.0.0.1:8501). Express serves both the API and the built React application on
   this port.

For development, run `npm run dev` instead and open [http://localhost:5173](http://localhost:5173). This starts the Vite
frontend on port 5173 and the API server on port 8501; Vite proxies `/api` requests to the server.

### Docker

From the cloned repository, build and run the image:

```bash
docker build -t kassandra .
docker run --name kassandra --rm \
  --env KASSANDRA_HOME=/etc/kassandra \
  --volume "/path/to/local/.kassandra:/etc/kassandra" \
  -p 8501:8501 kassandra
```

Replace `/path/to/local/.kassandra` with the host directory where you want to persist settings, then
open [http://localhost:8501](http://localhost:8501).

### Docker Compose

Choose where Kassandra keeps its own configuration with a profile:

```bash
docker compose --profile file up --build        # JSON files
docker compose --profile sqlite up --build      # SQLite database file
docker compose --profile postgres up --build    # PostgreSQL, started for you
docker compose --profile mysql up --build       # MySQL, started for you
docker compose --profile firestore up --build   # Firestore emulator, started for you
```

Open [http://localhost:8501](http://localhost:8501) and create a connection with host `cassandra` and port `9042` (the
service name resolves inside the Compose network; no authentication or SSL). Cassandra can take a minute to become
healthy before Kassandra starts. Its materialized views are turned on (`materialized_views_enabled: true`; they are off
by default since Cassandra 4.0). The backend is preconfigured by the profile (so it is fixed on the Configuration page).

By default, Kassandra's configuration and the PostgreSQL/MySQL data are temporary (tmpfs) and gone after
`docker compose down`. To keep them, point `KASSANDRA_DATA` (JSON files, SQLite file), `POSTGRES_DATA` or `MYSQL_DATA`
at a local folder, e.g. `KASSANDRA_DATA=$PWD/.kassandra docker compose --profile sqlite up --build`; the folder must be
writable by the container's user. The Firestore emulator only keeps its data in memory. Cassandra data is kept in the
`cassandra-data` volume; `docker compose down -v` removes it.

Connection hosts must be reachable from inside the container. For Cassandra running on your host with Docker Desktop,
use `host.docker.internal`; for another container on the same Docker network, use its container name. Certificate paths
must also be accessible inside the Kassandra container.

### Kubernetes (Helm)

A Helm chart lives in [`charts/kassandra`](https://github.com/irajhedayati/kassandra/tree/main/charts/kassandra). From
the cloned repository:

```bash
helm install kassandra ./charts/kassandra
```

Each release also publishes the chart to GitHub Container Registry, so you can install it without cloning the
repository:

```bash
helm install kassandra oci://ghcr.io/irajhedayati/charts/kassandra --version <version>
```

The service is a `ClusterIP`, so it isn't reachable from outside the cluster by default. To open it locally, forward the
port and leave the command running:

```bash
kubectl port-forward svc/kassandra 8501:8501
```

Then open [http://localhost:8501](http://localhost:8501). To use a different local port, such as when 8501 is taken,
run `kubectl port-forward svc/kassandra 9000:8501` and open `localhost:9000`.

Kassandra keeps one active Cassandra session in memory, so the chart always runs a single replica. Connection hosts must
be reachable from inside the cluster.

Common values (set with `--set key=value` or `-f my-values.yaml`):

| Value                       | Default            | Description                                                                                                                          |
|-----------------------------|--------------------|--------------------------------------------------------------------------------------------------------------------------------------|
| `image.tag`                 | chart `appVersion` | Kassandra image tag.                                                                                                                 |
| `persistence.enabled`       | `true`             | Store connection profiles on a PersistentVolumeClaim. If `false`, an `emptyDir` is used and profiles are lost when the pod restarts. |
| `persistence.size`          | `100Mi`            | Size of the claim.                                                                                                                   |
| `persistence.storageClass`  | cluster default    | Storage class for the claim.                                                                                                         |
| `persistence.existingClaim` | none               | Use an existing PVC instead of creating one.                                                                                         |
| `sessionIdleMinutes`        | `120`              | Idle minutes before the Cassandra session is closed.                                                                                 |
| `ingress.enabled`           | `false`            | Expose Kassandra through an Ingress instead of port-forwarding.                                                                      |
| `env`                       | `[]`               | Extra environment variables for the container.                                                                                       |

To upgrade or remove the release:

```bash
helm upgrade kassandra ./charts/kassandra
helm uninstall kassandra
```

`helm uninstall` also deletes the PersistentVolumeClaim the chart created, and with it your saved profiles. A claim
supplied through `persistence.existingClaim` is left alone.

The chart keeps the configuration in JSON files on its volume. To use another [storage backend](#storage-backends), set
it through `env` rather than on the Configuration page (the choice made on the page is saved outside the volume and is
lost when the pod restarts). For example, PostgreSQL with the connection URL from a Secret:

```yaml
env:
  - name: KASSANDRA_STORAGE
    value: postgres
  - name: KASSANDRA_DB_URL
    valueFrom:
      secretKeyRef:
        name: kassandra-db
        key: url   # postgres://user:password@host:5432/kassandra
```

With PostgreSQL, MySQL, or Firestore the configuration does not live on the volume, so `persistence.enabled=false` is
fine.

## User Guide

### 1. Connection Management

#### Creating a new connection

1. Expand **Manage connections** in the sidebar and click **+ New profile**.
2. Fill in the connection details:
    - **Name**: A friendly name for the profile.
    - **Hosts (comma-separated)**: Node IP addresses or hostnames, such as `127.0.0.1`.
    - **Port**: Cassandra native protocol port, usually `9042`.
    - **Default keyspace**: Optional initial keyspace.
    - **Username / Password**: Credentials if authentication is required.
    - **Enable SSL**: Enable this for encrypted connections, then choose an **SSL protocol** and optionally provide an
      **SSL cert path** on the server filesystem.
    - **Consistency**, **Timeout (s)**, and **Protocol version**: Adjust to match your cluster.
    - **Local datacenter (optional)**: Enter a cluster datacenter name to prefer nodes in that datacenter. Leave empty
      for no datacenter preference. An unknown name produces a connection error listing available datacenters.
    - **Read-only**: Only allow reads while connected with this profile; see [Read-only profiles](#read-only-profiles).
3. Click **Create**.

![Connection profile dialog](1.create-connection.png)

#### Connecting and managing profiles

1. Select a saved profile from **Connection profile** in the sidebar.
2. Click **Connect**. The connection status and **Schema** section appear when connected. While a connection attempt is
   running, the button becomes **Stop**; click it to cancel the attempt.
3. Click **Reconnect** at any time to disconnect and reconnect to the current profile, for example after the cluster or
   your credentials change. It also becomes **Stop** while it runs; stopping a reconnect leaves you disconnected.
4. To switch profiles or edit the selected profile, click **Disconnect** first.
5. Under **Manage connections**, click **Edit selected** to change settings and **Save changes** to persist them. The
   dialog also provides **Delete**, with confirmation, to remove the profile.

Each browser tab or window has its own connection, so you can be connected to different clusters at the same time.
Reloading a tab keeps its connection; opening a new tab starts disconnected. Profiles, column metadata, and saved
queries are shared by all tabs. A connection that has been idle for two hours is closed by the server (set
`KASSANDRA_SESSION_IDLE_MINUTES` to change this), after which you need to connect again. Duplicating a tab in the
browser copies its connection identity, so use a new tab or window instead.

#### Read-only profiles

Tick **Read-only** in a profile to browse a cluster, such as production, without the risk of changing it. While
connected with a read-only profile:

- The CQL editor runs only `SELECT`, `USE` and `LIST` (`LIST ROLES`, `LIST USERS`, `LIST PERMISSIONS`) statements.
  Anything else, including `INSERT`, `UPDATE`, `DELETE`, `BEGIN BATCH`, `TRUNCATE`, `GRANT`, and `CREATE`, `ALTER` or
  `DROP`, is refused before it reaches Cassandra, and the execution report says why. As with any failed statement, the
  run stops there: the statements before it have run, and those after it are skipped.
- The **Insert Record** tab, **Edit** and **Delete** in the row details, and the **+** buttons that create keyspaces
  and tables are hidden.
- The sidebar shows a **Read-only** badge next to the connection status.

![The Read-only setting in the connection profile dialog](images/read-only-setting.png)

<img src="images/read-only-badge.png" alt="The Read-only badge next to the connection status" width="284" />

Browsing, filtering, copying rows and Kassandra's own settings (column settings in Table Info, saved queries and
favorites) work as usual. The check is made by the Kassandra server, not just hidden in the browser, but it is not a
Cassandra permission: for a hard guarantee, also connect with a Cassandra role that only has `SELECT` permission.

Existing profiles stay writable after upgrading. To change the setting, disconnect, then edit the profile.

#### Importing connection profiles

If you already have connection profiles from a teammate or a previous install, you don't need to re-enter them by hand.

1. Expand **Manage connections** and click **Import configuration**.
2. Either drag and drop a `.json` file, click to browse for one, or switch to the **Paste JSON** tab and paste the
   configuration directly.
3. The file can contain a single profile, an array of profiles, or an object with a `connections` array.
4. Click **Import**. Each profile is imported individually, and the dialog lists which ones succeeded or failed.

![Importing connection profiles](import-profile.gif)

### 2. Browsing Data

1. In the sidebar's **Schema** section, search for or select a **Keyspace**, then a **Table**.
2. Open the **Data Browser** tab to view rows.
3. Use the sidebar's **Refresh** button to reload schema lists after schema changes.

Click the star beside the selected keyspace in the top bar to add or remove it from favorites. Favorites are saved per
connection profile and appear first in the keyspace selector.

Click the **</>** button beside the keyspace selector to see the keyspace's `CREATE KEYSPACE` statement (see
[Showing a table's CQL](#showing-a-tables-cql)).

#### Materialized views

When a keyspace has materialized views, the table selector lists them under **Views**, after its tables under
**Tables** (and reads *Select table or view*). Open a view like a table: the grid, filters, paging, **Copy** and
**Export** work the same, and a small *view* badge follows its name in the top bar.

<img src="images/views_list.png" alt="The table selector with the keyspace's tables and views" width="275" />

Views are read-only: Cassandra keeps each one in sync with its base table, so rows are inserted, edited and deleted in
the base table. A view has no **Insert Record** tab, and its row details have no **Edit** or **Delete**. In
[Table Info](#6-table-info), a view shows its base table, as a link that opens it, and its `WHERE` clause.

![A materialized view in the data browser, with no Insert Record tab](images/materialized_view_browser.png)

Since Cassandra 4.0, creating views is off by default: set `materialized_views_enabled: true` in `cassandra.yaml`
(`enable_materialized_views` in 4.0), or `CREATE MATERIALIZED VIEW` fails with *Materialized views are disabled*. Views
that already exist can be browsed either way.

#### Keyspace panel

Click the **ⓘ** button next to the keyspace in the top bar to open the keyspace panel in place of the table; click it
again, click **×**, or select another table to close it. It shows:

- **Replication**: the strategy, the replication factor or the replicas of each datacenter, and durable writes.
- **User-defined types**: each type's fields and their types, and the tables that use it, directly or through another
  type.
- **Functions**: each function's signature, return type, language, what it does with null input, and its body.
- **Aggregates**: each aggregate's state function, state type, final function, initial condition and return type.

Each type, function and aggregate has **Show CQL** (its `CREATE` statement) and **Copy**; **Show CQL** at the top shows
the whole keyspace. Sections without objects say so. Unless the profile is read-only or the keyspace is one of
Cassandra's own, the panel also has **Alter keyspace** and **Drop keyspace** (see
[Changing and dropping keyspaces and tables](#changing-and-dropping-keyspaces-and-tables)).

![The keyspace panel, opened from the ⓘ button next to the keyspace](images/keyspace_panel.png)

![Data Browser with column filters and pagination](data_browser.png)

#### Data grid controls

- **Filtering**: Enter values in the column fields above the grid, then click **Apply**. Click **Clear** to remove
  filters. Most columns use equality filters; map columns also offer *Key = value*, *Contains key*, and *Contains
  value*. The generated query uses `ALLOW FILTERING`, which can scan substantial data for non-key columns.
- **ALLOW FILTERING note**: When an applied filter is on a column that is neither part of the primary key nor indexed
  for that filter, a note above the grid names the column and explains that Cassandra reads the table and drops the
  rows that don't match, which on a large table can scan every partition. **Create index on …** opens
  [Create index](#indexes) for that column (with the map's keys or entries for those filters). An index on a map's
  values doesn't serve a *Contains key* filter, for example. Click **×** to stop showing the note for that table; it is
  remembered in this browser.
- **Generate CQL**: Next to **Apply**, sends a `SELECT` with the *applied* filters (not edits you have not applied yet)
  to the CQL editor below, where you can review, change and run it.
- **Sort and filter the loaded page**: Click a column header to sort ascending, click again for descending, and a third
  time to clear. Type in the box under a header to filter that column. These apply only to the rows already loaded on
  the current page, do not query Cassandra, and reset when you switch tables. Use the filters above the grid to search
  the whole table.
- **Copy**: **MD**, **CSV**, **TSV**, and **JSON** above the grid copy the rows to the clipboard.
- **Export**: Next to **Copy**, downloads every page of the table, not just the one on screen, as **CSV**, **TSV**,
  **JSON** (one array) or **NDJSON** (one object per line). It uses the applied filters and the shown columns (hidden
  ones are left out), and with **TTL / write time** checked it adds the same `<column>.ttl` and `<column>.writetime`
  columns as **Copy**; values are written as **Copy** writes them. Set a **Row limit** to stop early. While it runs,
  the number of rows received so far is shown next to **Cancel**, which stops the download and the reading from
  Cassandra. The file is named `<keyspace>.<table>-<yyyy-mm-dd>.<ext>`. The sort and the filters under the column
  headers only apply to the page on screen, so the file doesn't follow them.
- **TTL / write time**: Check it above the grid to see when each cell was written and when it expires. The current
  page is reloaded with `TTL()` and `WRITETIME()` of every column that has them, and a muted second line under each
  cell shows the write time in local time and the remaining TTL (`2h 14m`, or *none*); hover it for the exact values
  (microseconds since the epoch, seconds). The row details list them for every column. Key columns, counters and
  non-frozen collections have neither (Cassandra rejects them), so they show *n/a*. With the box checked, **Copy**
  adds a `<column>.ttl` (seconds) and a `<column>.writetime` (microseconds) column after each such column. It is off
  by default and remembered per table in this browser.
- **Pagination**: Choose 10, 25, or 50 **Rows per page**. Use **Next page** to continue and **Reset** to return to the
  first page.
- **Refresh**: The button above the grid reloads the current page and its schema and metadata.
- **Selection**: Click a row to open its details' dialog. Primary and clustering key columns are marked `(pk)` and `(ck)`
  in the grid.

![The ALLOW FILTERING note above the grid, with a Create index shortcut](images/allow_filtering_explained.png)

![TTL / write time checked: the write time and TTL under each cell](images/show-ttl1.png)

![TTL and write time of every column in the row details](images/show-ttl2.png)

![The Export menu above the data grid: format and row limit](images/export2.png)

#### Creating keyspaces and tables

Use the **+** buttons in the sidebar's **Schema** section. Each dialog has a **?** button with an inline guide to the
options, and a **CQL preview** showing the statement that will run. Names are created exactly as typed (case-sensitive).

**Create a keyspace** (the **+** beside **Keyspace**):

1. Enter a name: it must start with a letter, use only letters, digits, and underscores, and be at most 48 characters.
2. Choose a **Replication strategy**: *SimpleStrategy* takes one replication factor for the whole cluster (development
   or a single datacenter); *NetworkTopologyStrategy* takes replicas per datacenter and is recommended for production.
   Datacenter names from the connected cluster are suggested as you type.
3. Optionally turn off **Durable writes** (not recommended) or tick **IF NOT EXISTS**.
4. Click **Create**. The keyspace list refreshes and the new keyspace is selected.

![Creating a keyspace](images/create-keyspace.gif)

**Create a table** (the **+** beside **Table**, enabled once a keyspace is selected):

1. Enter a table name and add columns. For each, choose its kind (*Partition key*, *Clustering*, *Regular*, or *Static*)
   and its type; `list`, `set`, and `map` columns also take element types and an optional `frozen`.
2. Columns are listed in key order: partition key columns form the partition key in the order shown, and clustering
   columns are sorted in the order shown, each ASC or DESC.
3. Optionally expand **Table options** to set a comment, default TTL, GC grace seconds, compaction, and compression.
   Blank fields use the server defaults.
4. The preview explains anything invalid, for example no partition key, duplicate column names, a collection in a key
   that is not frozen, or a static column without a clustering column. **Create** is enabled once the definition is
   valid.

![Creating a table](images/create-table.gif)

#### Changing and dropping keyspaces and tables

These actions are not offered for read-only profiles or for Cassandra's system keyspaces (the server refuses them too),
and the table actions are not offered for materialized views.

**Alter a table**: click **Alter table** in [Table Info](#6-table-info).

- **Columns** lists the current columns. Type a new name in **rename to…** to rename a primary key column (only those
  can be renamed), or tick **Drop** to drop a regular or static column and its data.
- **+ Add column** adds a regular or static column of any type, with element types and `frozen` for collections.
- **Table options** starts at the table's current comment, default TTL, GC grace, compaction, compression and caching;
  only the ones you change are altered.
- The **CQL preview** has one `ALTER TABLE` statement per change. A change that can't be made is explained in its place,
  for example a key column to drop, an existing column to add again (Cassandra can't change a column's type), a static
  column on a table without clustering columns, or an indexed column; **Apply** stays disabled until it is fixed.
- **Apply** runs the statements in order and lists each one as applied, failed (with Cassandra's error) or skipped
  after a failure. Table Info and the sidebar refresh. Kassandra drops the [column settings](#6-table-info) of dropped
  columns and moves those of renamed ones.

**Alter a keyspace**: click **Alter keyspace** in the [keyspace panel](#keyspace-panel). The dialog has the controls of
**Create keyspace**, filled in with the current replication and durable writes, and changes only what you edit. After a
replication change, run a full repair (`nodetool repair -full`) on each node before reading at the new consistency
level; for a new datacenter, run `nodetool rebuild -- <existing datacenter>` on its nodes instead; where replicas were
removed, `nodetool cleanup` frees the space. The dialog says which apply.

**Truncate or drop**: **Truncate** and **Drop table** in Table Info, and **Drop keyspace** in the keyspace panel, explain
what is lost and show the statement. Type the table or keyspace name exactly to enable the button (and **Enter**).

- **Truncate** deletes every row, on every node, and the rows of the table's views; the table stays. Unless
  `auto_snapshot` is turned off, each node keeps a snapshot of what it deletes.
- **Drop table** deletes the table, its data and its indexes, and Kassandra's column settings for it. A table with
  materialized views can't be dropped until they are.
- **Drop keyspace** deletes the keyspace and everything in it; Kassandra also forgets it as a favorite.

Afterwards the dropped table or keyspace is deselected and the sidebar refreshes. If the nodes didn't agree on the new
schema within the driver's wait (10 seconds by default), the dialogs say so: the change is made, but some nodes may not
see it yet.

### 3. Inserting, Updating, and Deleting Records

#### Inserting records

1. Open the **Insert Record** tab.
2. Fill in the form generated from the table schema. It provides type-specific fields, including collection editors for
   maps, lists, and sets.
3. Provide the primary key values. Empty fields are omitted from the generated INSERT; for generated identifiers, you
   can use `uuid()` or `now()` in the CQL editor for UUID or TIMEUUID columns respectively.
4. Click **Generate CQL** to send the INSERT statement to the editor below.
5. Review or edit the statement, then click **Execute Query** to insert the record.
6. Return to **Data Browser** and click **Refresh** to see the result.

![Generating an INSERT statement from the record form](insert.gif)

**Map columns.** A map column shows its entries as key/value rows. Click **+ Add entry** to add one:

- If the column has a map schema (see [Table Info](#6-table-info)), a searchable **Select a key…** dropdown lists the
  defined keys. Choosing one switches the value field to that key's type: text, JSON, enum, number, date or time,
  checkbox, and so on. Keys already used are not offered again.
- To use a key that is not defined, type it in the search box and choose **Use "…" as a custom key**, or choose **Custom
  key…** and type it.
- Without a map schema, type the key and value directly.
- Entries with an empty key or value are left out of the generated statement.

![Inserting a record with a map column](images/map-insert.png)

![Picking a map key from the defined keys](images/map-schema.gif)

**List columns.** Lists of primitive types show one input per item. Use **+ Add item** to append an item and **×**
to remove one. Inputs match the element type (such as numbers, dates, or booleans); configured enums use dropdowns.
Sets and nested collections use a JSON-array field. When editing an existing row, click **Generate CQL**, review the
statements, and execute them to save the changes.

![Editing a list of phone numbers](images/list-editor.gif)

**User-defined type and tuple columns.** A UDT column shows one labelled input per field (with the field's type), and a
tuple column one input per position (**#1**, **#2**, …). Each uses the input of its type: numbers, dates, checkboxes,
UUIDs and so on, and the same editors again for a UDT or tuple inside a UDT. Lists and sets of UDTs or tuples have
**+ Add item**, and maps whose values are UDTs or tuples **+ Add entry**, each item with these editors. When you edit
a row, every field starts at its current value; empty fields are written as `null`.

- Frozen and non-frozen UDTs are edited the same way. When updating, a non-frozen UDT sets only the fields you changed
  (`SET home.street = 'High'`); a frozen UDT and a tuple are replaced whole.
- The generated CQL writes UDT literals (`{street: 'Main', zip: 1}`, field names quoted when needed) and tuple
  literals (`(1, 'a')`).
- Kassandra reads the keyspace's types for these editors. A type it can't find, and types without an editor (such as
  `vector`), are edited as JSON.

#### Updating records

1. Click a row in **Data Browser** to open its details' dialog.
2. Click **Edit** and change the desired values. Primary key fields are read-only.
3. Click **Generate CQL** to send the changes to the CQL editor.
4. Review the generated statements and click **Execute Query** to apply them.
5. Refresh the data browser to see the updated row.

![Editing a row with a map column](images/edit-map-column.png)

Generating CQL does not write to Cassandra; inserts and updates take effect when you execute the generated query.

#### Deleting records

1. Click a row in **Data Browser**.
2. Click **Delete** in the details' dialog.
3. Confirm the deletion. This deletes the record directly and refreshes the data browser. You can also press
   **Option+D** (macOS) or **Alt+D** while the details dialog is open, then confirm.

### 4. CQL Editor

The **CQL Editor** is a collapsible panel at the bottom of the application, available whenever a connection is active.
You can use it before selecting a table, including to create keyspaces or tables.

1. Click the **CQL Editor** heading to expand it if collapsed.
2. Enter a query, using a fully qualified table name when needed:

   ```sql
   SELECT * FROM demo_shop.users LIMIT 25;
   ```

3. Click **Execute Query**, or press **Cmd+Enter** on macOS / **Ctrl+Enter** on Windows and Linux.
4. Read the returned rows in the results table and the outcome of each statement in the execution report above it.
   Use **Next page** when more results are available.
5. The line under the results shows when the run started and how long it took.

When the editor is too narrow for its toolbar, **Format CQL**, **Save query**, **Saved queries**, **History** and
**Enable Tracing** move into the **⋯** menu next to **Execute Query** (tracing as an item with a check mark when on),
and if that is not enough the consistency selectors follow as submenus. **Execute Query** and **Next page** always stay
in the toolbar.

The editor pane takes at most three quarters of the window height and scrolls when its results (or a trace) are longer,
with the toolbar pinned to its top.

![Executing queries in the CQL Editor](3.cql-editor.gif)

#### Running multiple statements

The editor content is split on `;` and the statements run one by one, in order:

```sql
UPDATE demo_shop.users
SET profile = profile + {'new_key': 'new_value'}
WHERE user_id = :user_id;

DELETE
profile['tier'] FROM demo_shop.users
WHERE user_id = :user_id;

SELECT profile
FROM demo_shop.users;
```

Set the `user_id` parameter type to `uuid` and enter the ID of an existing demo user.

![Multi-statement execution report](images/multi-statement.png)

Semicolons inside string literals, quoted identifiers, and comments do not split, and a `BEGIN BATCH ... APPLY BATCH`
block counts as a single statement. Each execution may contain **at most one `SELECT`**; with more, nothing runs and
the message names the offending statements.

The **execution report** has one line per statement, numbered by its position in the editor and labeled with its
command (`#2 DELETE`):

| Color            | State                                           |
|------------------|-------------------------------------------------|
| Grey, spinning   | Queued                                          |
| Blue, spinning   | Running                                         |
| Green            | Succeeded                                       |
| Red              | Failed (the error message is shown on the line) |
| Grey, no spinner | Skipped because an earlier statement failed     |

Execution stops at the first failure; earlier successful statements are not rolled back. A successful line reports what
happened:

- **SELECT**: the number of rows returned (the rows appear in the results table; **Next page** re-runs only the
  `SELECT`, never the other statements).
- **INSERT**: the number of rows inserted (one per statement).
- **DELETE**: the number of rows deleted, or cells when the statement names columns (`DELETE a, b FROM ...`).
  Cassandra does not report this, so Kassandra counts the rows matching the `WHERE` clause just before running to
  delete. If that count is unavailable the line just says "Deleted".
- Statements with an `IF` condition that was not met are reported as "Not applied".

#### Consistency level

Statements run at the connection profile's consistency level. To use another for a run, for example to check whether a
row is visible at `ONE` versus `QUORUM`, choose it in the selector next to **Execute Query**. It applies to every
statement of the run and to **Next page** (which keeps the level the run started with). Choose **Profile default (…)**
to go back to the profile's level.

The smaller **Serial default** selector sets the serial consistency of lightweight transactions (`INSERT`, `UPDATE` or
`DELETE` with `IF`, or a batch containing one): `SERIAL`, or `LOCAL_SERIAL` to keep the Paxos round within the local
datacenter. Without a choice Cassandra uses `SERIAL`. Other statements ignore it.

A line of the execution report shows the level (`ONE`, `serial LOCAL_SERIAL`) when its statement ran at one other than
the profile's. The choice is kept for the browser tab, also across reloads, and reset when the tab connects to another
profile. Changing it doesn't edit the profile.

![Choosing the consistency level of a run](images/consistency-per-query1.png)

![Choosing the serial consistency of a run](images/consistency-per-query2.png)

#### Tracing

Turn on **Enable Tracing** next to **Execute Query** to run every statement of the next runs with tracing, including
**Next page**. Cassandra then records the steps each node takes for the statement in `system_traces`. Tracing adds
writes on the cluster, so the switch starts off in every new editor.

- Each traced statement gets a **Trace** link in the execution report, and the trace of the last one opens under the
  results. Click another statement's **Trace** link to see its trace, or **×** to close it.
- The trace shows the **Coordinator**, the total **Duration**, the **Request**, when it **Started**, how many **Nodes**
  and **Events** it involved, and its **Parameters**.
- Below, the events are grouped by node, the coordinator first. Each has its elapsed time on that node, the time the
  step took, a bar on the trace's time scale, the activity and the thread. Steps that take at least a fifth of the
  trace are highlighted.
- **Copy as text** copies the trace, laid out the same way.
- Cassandra writes traces in the background, so right after a statement its trace may not be complete yet. Kassandra
  waits a few seconds; if the trace is still being written, it says *Trace not ready yet*: click **Retry** a moment
  later. Traces are kept for 24 hours.

![Enable Tracing, the Trace link in the execution report, and the trace under the results](images/query_tracing.png)

#### Parameters

Write named placeholders as `:name` instead of pasting values into the query:

```sql
SELECT *
FROM ks.table1
WHERE c1 = :filter_value;
```

A **Parameters** panel appears under the editor with one row per placeholder. Pick the CQL **type** (`text` by default;
also `int`, `bigint`, `smallint`, `tinyint`, `varint`, `float`, `double`, `decimal`, `boolean`, `uuid`, `timeuuid`,
`timestamp`, `date`, `time`, `inet`, and `blob`), enter a value, and execute. Press **Enter** in a value field to run
the query. Values are bound as prepared-statement parameters, so they are never inserted into the CQL text. Placeholders
inside string literals, quoted identifiers, and comments are ignored.

![Running a parametrized query](images/parametrized-query.gif)

#### Formatting

**Format CQL** (next to **Save query**) rewrites the query in the editor for readability: clauses such as `FROM`,
`WHERE` and `ORDER BY` start new lines, `AND` conditions and long column lists are indented, and `CREATE TABLE` columns
go one per line. CQL keywords (`SELECT`, `FROM`, `WHERE`, `PRIMARY KEY`, `USING TTL`, `COUNT(*)`, ...) are written in
upper case;
identifiers, data types, function names such as `now()`, quoted names, string literals, comments, `:name` parameters and
the order of statements are left exactly as written. It does not run or save anything, and **Undo** in the editor brings
the previous text back.

#### Saved queries

- **Save query** (enabled when the editor has text) asks for a **Name**, an optional **Description**, and the **Query**,
  and stores them with the parameter types.
- **Saved queries** lists them. **Open** loads a query and its parameter types into the editor, **Edit** changes it, and
  **Delete** removes it after confirmation.
- **Export** downloads all saved queries as JSON and **Import** loads a JSON file, for sharing with teammates.

Saved queries are kept in the [configuration storage](#storage-backends) (with JSON files, in `config.json` under
`saved_queries`).

![Saving and reopening a query](images/saved-query.gif)

#### History

Every run of the editor is recorded in the history of the connection profile you are connected with, so you can get back
to a query you ran earlier without saving it. Click **History** (next to **Saved queries**) to see the runs, newest
first. Each entry shows the first lines of the query, its parameters, when it ran, how long it took, how many statements
ran, and whether it **Succeeded** (green) or **Failed** / **Partly failed** (red, with the error of the failing
statement).

- Type in **Search** to show only queries containing that text. Scroll down, or click **Load more**, for older runs.
- **Open** loads the query into the editor with its parameter types and values. Use the arrow keys to choose an entry
  and **Enter** to open it; **Esc** closes the list.
- **Save as query** opens **Save query** with the query and its parameter types filled in.
- **Delete** removes one entry; **Clear history** removes them all after confirmation. Saved queries are not affected.

Running the same text with the same parameters again moves its entry to the top instead of adding another, and **Next
page** is not a new run. See [Storage backends](#storage-backends) for how many entries are kept and how to leave
parameter values out.

![The History list of the CQL editor](images/query-history.png)

#### Copying results

The **Copy** buttons above the results table (**MD**, **CSV**, **TSV**, **JSON**) copy the displayed rows to the
clipboard.

**Export**, next to them, runs the `SELECT` again, with the same parameters and consistency level, and downloads every
page of its result as **CSV**, **TSV**, **JSON** or **NDJSON**, with an optional **Row limit** and **Cancel**, as in
the data browser. The file is named after the table the `SELECT` reads (`<keyspace>.<table>-<yyyy-mm-dd>.<ext>`).

![The Export menu above the CQL results](images/export1.png)

### 5. Keyboard Shortcuts

Press **/** anywhere outside a text field to open the shortcut list; **Esc** closes it.

| Shortcut               | Action                                                      |
|------------------------|-------------------------------------------------------------|
| `/`                    | Show the list of shortcuts                                  |
| `Cmd`/`Ctrl` + `D`     | Open the keyspace selector                                  |
| `Cmd`/`Ctrl` + `T`     | Open the table selector                                     |
| `Option`/`Alt` + `K`   | Open the keyspace selector (when the browser reserves `D`)  |
| `Option`/`Alt` + `T`   | Open the table selector (when the browser reserves `T`)     |
| `Cmd`/`Ctrl` + `Enter` | Execute the statements in the CQL editor                    |
| `Option`/`Alt` + `D`   | Delete the row open in the details dialog (asks to confirm) |
| `↑` / `↓`, `Enter`     | Choose a query in **History** and open it in the editor     |
| `Enter`                | Confirm the dialog (Truncate, Drop: once the name is typed) |
| `Esc`                  | Close the shortcut list                                     |

Some browsers, Safari among them, keep `Cmd`/`Ctrl` + `D` (bookmark) and `Cmd`/`Ctrl` + `T` (new tab) for themselves;
use the `Option`/`Alt` aliases there.

![Keyboard shortcuts](images/keyboard-shortcuts.png)

### 6. Table Info

The **Table Info** tab displays column names, CQL types, and partition and clustering key information. It also lets you
customize how Kassandra displays and edits columns:

- **Hide**: Exclude a column from the data browser.
- **Text fields**: Choose `text`, `JSON`, or `enum` presentation from the **Type** dropdown. For enums, enter the
  allowed values as a comma-separated list.
- **Map Schema**: Click **Edit Schema** on a map column to define its known keys. Each row has a **Key**, a **Label**
  shown in the forms, and a value **Type** (text, JSON, enum, or a scalar CQL type). The defined keys are offered when
  adding map entries in the forms.

![Editing a map schema](images/edit-map-schema.png)

Click **Save** to persist these settings, or **Cancel** to discard pending changes. These settings customize Kassandra's
interface; they do not alter the Cassandra table schema.

Settings are kept per connection and table. To reuse them, for example for the same table on another connection, click
**Import schema** and choose that table's metadata file (`tables/<connection>-<keyspace>.<table>.json` in the
configuration directory). The file must be valid metadata and every column in it must exist in the current table; if the
table already has settings, they are replaced only after you confirm.

Next to **Show CQL**, **Alter table**, **Truncate** and **Drop table** change the table (see
[Changing and dropping keyspaces and tables](#changing-and-dropping-keyspaces-and-tables)); they are not offered for
read-only profiles, views or system keyspaces.

![Table Info: Truncate, Drop table, Create index, and the table's indexes and views](images/indexes_views_table_info.png)

#### Indexes

Below the columns, **Indexes** lists the table's indexes:

- **Name** and **Kind**: *Secondary*, *SAI* (storage-attached), *SASI*, or *Custom* with its class.
- **Target**: the indexed column, with **KEYS**, **VALUES**, **ENTRIES** or **FULL** when the index covers part of a
  collection.
- **Options**: any other index options.

Indexed columns are marked *indexed* in the column list; hover the mark for the index names.

**Create index** (not for read-only profiles, views or system keyspaces) opens a dialog:

1. Choose the **Column**. Counters and a table's only partition key column can't be indexed, so they aren't offered;
   columns already indexed are marked.
2. For a map, choose what to index: its **Values**, **Keys** or **Entries** (a key and its value). A list or set is
   indexed on its values, and a frozen collection as a whole.
3. Choose the **Kind**. **SAI** is offered first on clusters that support it (Cassandra 5.0 and later, DSE 6.8 and
   later): it is smaller, suits columns with many distinct values, and supports range queries on numbers and dates.
   Elsewhere the dialog starts at **Secondary** and says which version the cluster runs.
4. Keep the suggested **Name** (`<table>_<column>_idx`) or type another, and tick **IF NOT EXISTS** if needed.
5. The **CQL preview** shows the statement, or explains what is wrong (for example, a column already indexed for that
   target). Click **Create**; the index appears in the list.

The **?** guide explains when an index helps and what it costs: every write also updates it, it takes disk space on
each node, and a query on the index alone still asks every node. **Drop**, next to each index, removes it after
confirmation; the table's data stays.

#### Views of a table

**Materialized views** lists the views built on the table, with their `WHERE` clause; click one to open it in the data
browser. For a view, Table Info is titled **View Schema** and shows the base table, as a link that selects it, whether
the view has all its columns, and its `WHERE` clause, instead of indexes and views (a view can have neither).

#### Showing a table's CQL

Click **Show CQL** to see the `CREATE TABLE` statement of the table, with its clustering order and every table option
(compaction, compression, caching, TTL, GC grace and so on), followed by a `CREATE INDEX` statement for each of its
indexes and a `CREATE MATERIALIZED VIEW` statement for each view built on it. For a view, it shows the view's
`CREATE MATERIALIZED VIEW`. It is rebuilt from `system_schema` and laid out like `cqlsh DESCRIBE`, so it runs unchanged in
`cqlsh` to recreate the table, for example on another cluster. Types the table uses are in the keyspace's CQL.

![Show CQL in the Table Info tab](images/show-table-def1.png)

- **Copy** copies the statements to the clipboard.
- **Open in CQL editor** puts them in the CQL editor below, where you can change and run them.
- **Close** or **Esc** closes the window.

![The CREATE TABLE statement of a table](images/show-table-def2.png)

The **</>** button beside the keyspace selector does the same for the keyspace: its `CREATE KEYSPACE` statement,
followed by a `CREATE TYPE` for each user-defined type (each after the types it uses), then its functions and
aggregates. The tables have their own.

## Configuration

Kassandra keeps connection profiles, favorite keyspaces, saved queries, and column metadata on the server. Where it
keeps them, and the theme, are set on the **Configuration** page: the gear icon at the bottom of the sidebar.

### First run

The first time Kassandra starts with no configuration, it opens the Configuration page instead of the application, so
you can choose where to keep the configuration before anything is written. Accept the default (JSON files in
`~/.kassandra`) or pick another location or storage backend, then continue. The page is skipped when the location or the
backend is fixed by an environment variable (`KASSANDRA_HOME`, `KASSANDRA_STORAGE`), as in the Helm chart and the Docker
Compose profiles, or when a configuration already exists.

### Appearance

**Appearance** chooses **Light**, **Dark**, or **System** (follows the operating system). It is remembered per browser,
not in the configuration.

### Storage backends

| Backend                  | Where the configuration lives                                      | Fixed with                                                              |
|--------------------------|--------------------------------------------------------------------|-------------------------------------------------------------------------|
| **JSON files** (default) | `config.json`, `tables/*.json` and `history/*.json` in a directory | `KASSANDRA_HOME`                                                        |
| **SQLite**               | One database file                                                  | `KASSANDRA_STORAGE=sqlite`, `KASSANDRA_SQLITE_PATH`                     |
| **PostgreSQL**           | Tables in a schema of a PostgreSQL database                        | `KASSANDRA_STORAGE=postgres`, `KASSANDRA_DB_URL`, `KASSANDRA_DB_SCHEMA` |
| **MySQL / MariaDB**      | Tables in a MySQL or MariaDB database                              | `KASSANDRA_STORAGE=mysql`, `KASSANDRA_DB_URL`                           |
| **Firebase (Firestore)** | Documents in a Firestore collection                                | `KASSANDRA_STORAGE=firestore`, `KASSANDRA_FIRESTORE_*`                  |

Choose the backend under **Storage** on the Configuration page. When you switch, Kassandra copies the current
configuration into the new storage if it is empty (clear the **Copy the current configuration** checkbox to start
empty); a storage that already holds a configuration is used as is. The previous storage is always left in place, so you
can switch back. PostgreSQL, MySQL, and Firestore can be shared by several Kassandra instances, for example by a team.

Every backend also keeps the query history of each connection profile, and copies it along when you switch. Each run of
the CQL editor is one entry: the editor text, its parameters, how many statements ran, whether they succeeded (or the
error of the one that failed), and how long the run took. Running the same text with the same parameters again moves
that entry to the top instead of adding another, and **Next page** adds nothing. Parameter values are recorded too; set
`KASSANDRA_HISTORY_VALUES=false` to keep only their names and types. Each profile keeps its latest 200 queries; set
`KASSANDRA_HISTORY_LIMIT` to keep more or fewer (the oldest are dropped first). Deleting a profile deletes its history.

Environment variables fix a setting and disable it on the page; this is the way to configure a deployment. If
`KASSANDRA_STORAGE` names an unknown backend, the server stops with an error listing the available ones. The choice made
on the page is remembered in `~/.kassandra/.backend`, which always stays in the default directory because it has to be
readable before any storage is. Database passwords and Firestore keys are saved in that file with mode `0600` and are
never sent back to the browser: the password field shows that one is saved, and leaving it empty keeps it.

#### JSON files

The default. Profiles, favorites, and saved queries are in `config.json`; column metadata is one file per connection and
table in `tables/` (`<connection>-<keyspace>.<table>.json`; characters other than letters, digits and `_` are
percent-encoded), and each profile's query history is one file in `history/` (`<connection>.json`, encoded the same
way). The directory is `KASSANDRA_HOME` if set, else the **Location** chosen on the Configuration page, else
`~/.kassandra`. Choosing an empty location copies the current configuration there (the old files are left in place); a
location that already holds a configuration is used as is.

#### SQLite

A single database file with a relational schema (connections and their hosts, favorite keyspaces, saved queries and
their parameters, per-table column metadata, and query history). Set the **Database file**; the default is
`kassandra.db` in the configuration directory. The schema is created and upgraded automatically at startup.

#### PostgreSQL and MySQL / MariaDB

Enter the **Host**, **Port** (default `5432` or `3306`), **Database**, **User**, and **Password**, and tick **TLS** to
encrypt the connection and verify the server certificate. For PostgreSQL, the tables go in **Schema** (default
`public`),
which is created if it does not exist. For MySQL, the database must already exist; the tables are created in it. The
user needs permission to create tables. Kassandra checks the connection before switching; if it fails, the previous
storage stays active.

Tick **TLS** whenever the database is reached over a network you do not trust: the configuration holds the connection
profiles, Cassandra passwords included. Without TLS, MySQL 8 sends Kassandra its public key to log in with
(`caching_sha2_password`), which someone able to intercept the connection could replace to learn the database password.

For deployments, set `KASSANDRA_STORAGE=postgres` or `mysql` and `KASSANDRA_DB_URL`, for example
`postgres://user:password@db.example.com:5432/kassandra` or `mysql://user:password@db.example.com:3306/kassandra`, plus
`KASSANDRA_DB_SCHEMA` for the PostgreSQL schema.

#### Firebase (Firestore)

Enter the **Project ID**, a **Collection** (default `kassandra`), and a **Service-account key** (paste the JSON key
file;
leave it empty to use Application Default Credentials). The service account needs read/write access to Firestore, for
example the role *Cloud Datastore User*. The `config` document, one `tables~<connection>-<keyspace>.<table>` document
per table and one `history~<connection>` document per profile are stored in the collection, next to `@version` and
`@lock` documents.

For deployments, set `KASSANDRA_STORAGE=firestore` with `KASSANDRA_FIRESTORE_PROJECT`, `KASSANDRA_FIRESTORE_CREDENTIALS`
(the key's JSON or the path of the key file), and `KASSANDRA_FIRESTORE_COLLECTION`. `FIRESTORE_EMULATOR_HOST=host:port`
points Kassandra at a Firestore emulator, which needs no key.

### Upgrading

Kassandra upgrades an older configuration automatically when it starts, and a lock stops two Kassandra instances sharing
the same storage from upgrading it at once. SQLite, PostgreSQL, and MySQL upgrade their schema. JSON files and Firestore
record the version that last wrote them; before upgrading, Kassandra copies every document to `backups/<old version>/`
in the same storage (a `backups` directory for JSON files).

Upgrading from 1.5.0 moves column metadata out of `config.json` into per-table files. Because 1.5.0 did not record which
connection the metadata belonged to, it is copied to every connection.

Upgrading from 1.6.0 adds the [Read-only](#read-only-profiles) setting to every connection profile, turned off, so
existing profiles stay writable, and adds the storage for the query history (`history/` files, `history~` documents in
Firestore, or the `query_history` tables). A Kassandra older than 1.7.0 sharing the same storage does not know about
read-only profiles and lets them write, so upgrade every instance that shares it.

Upgrading from 1.7.0 changes nothing in the configuration.

### Environment variables

Variables that name a storage setting fix it and disable it on the Configuration page.

| Variable                          | Default                         | Description                                                                         |
|-----------------------------------|---------------------------------|-------------------------------------------------------------------------------------|
| `HOST`                            | `127.0.0.1`                     | Address the server listens on (the Docker image sets `0.0.0.0`).                    |
| `PORT`                            | `8501`                          | Port the server listens on.                                                         |
| `KASSANDRA_HOME`                  | `~/.kassandra`                  | Directory of the JSON files backend; fixes **Location** on the Configuration page.  |
| `KASSANDRA_STORAGE`               | `file`                          | Storage backend: `file`, `sqlite`, `postgres`, `mysql`, or `firestore`.             |
| `KASSANDRA_SQLITE_PATH`           | `kassandra.db` in the directory | SQLite database file.                                                               |
| `KASSANDRA_DB_URL`                | none                            | PostgreSQL or MySQL / MariaDB connection URL.                                       |
| `KASSANDRA_DB_SCHEMA`             | `public`                        | PostgreSQL schema for the tables.                                                   |
| `KASSANDRA_FIRESTORE_PROJECT`     | none                            | Firebase project ID.                                                                |
| `KASSANDRA_FIRESTORE_CREDENTIALS` | Application Default Credentials | Service-account key JSON, or the path of the key file.                              |
| `KASSANDRA_FIRESTORE_COLLECTION`  | `kassandra`                     | Firestore collection.                                                               |
| `FIRESTORE_EMULATOR_HOST`         | none                            | `host:port` of a Firestore emulator to use instead of Firestore.                    |
| `KASSANDRA_SESSION_IDLE_MINUTES`  | `120`                           | Idle minutes before a tab's Cassandra connection is closed.                         |
| `KASSANDRA_HISTORY_LIMIT`         | `200`                           | Query history entries kept per connection profile; the oldest are dropped first.    |
| `KASSANDRA_HISTORY_VALUES`        | `true`                          | `false` (or `0`, `no`, `off`) records only the names and types of query parameters. |

See the [demo walkthrough](demo.md) for sample keyspaces, tables, and CQL data used in the screenshots.
