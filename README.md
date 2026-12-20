<div align="center">
  <img src="logo.png" alt="Kassandra; GUI for Cassandra databases" width="360">

# Kassandra

### See inside Cassandra.

Kassandra is an open-source web GUI for Apache Cassandra.

Explore keyspaces and tables, inspect and modify data, run CQL, and manage Cassandra connections without living in
`cqlsh`.

**Runs locally or in Docker. No hosted service required.**

[![GitHub Release](https://img.shields.io/github/v/release/irajhedayati/kassandra)](https://github.com/irajhedayati/kassandra/releases)
![License](https://img.shields.io/badge/license-MIT-blue.svg)
[![Tests](https://github.com/irajhedayati/kassandra/actions/workflows/test.yml/badge.svg)](https://github.com/irajhedayati/kassandra/actions/workflows/test.yml)
[![Docker Image CI](https://github.com/irajhedayati/kassandra/actions/workflows/docker-image.yml/badge.svg)](https://github.com/irajhedayati/kassandra/actions/workflows/docker-image.yml)
[![Release](https://github.com/irajhedayati/kassandra/actions/workflows/release.yml/badge.svg)](https://github.com/irajhedayati/kassandra/actions/workflows/release.yml)
[![Open Issues](https://img.shields.io/github/issues/irajhedayati/kassandra)](https://github.com/irajhedayati/kassandra/issues)
[![Last Commit](https://img.shields.io/github/last-commit/irajhedayati/kassandra)](https://github.com/irajhedayati/kassandra/commits)

![Node](https://img.shields.io/badge/node-26%2B-green)
![React](https://img.shields.io/badge/react-19-blue)
![TypeScript](https://img.shields.io/badge/typescript-5-blue)

[![Docker Image Version](https://img.shields.io/docker/v/hedayati/kassandra)](https://hub.docker.com/r/hedayati/kassandra)
[![Docker Pulls](https://img.shields.io/docker/pulls/hedayati/kassandra)](https://hub.docker.com/r/hedayati/kassandra)
[![Docker Image Size](https://img.shields.io/docker/image-size/hedayati/kassandra/latest)](https://hub.docker.com/r/hedayati/kassandra)

---

### Browse and query your Cassandra data

<img src="docs/3.cql-editor.gif" alt="Data Browser" width="640" />

### Edit data without writing CQL

![CQL Editor](docs/insert.gif)

### Edit list items

<img src="docs/images/list-editor.gif" alt="Editing a list of phone numbers" width="640" />

### Execute multiple CQL statements

<img src="docs/images/multi-statement.png" alt="Multi-statement CQL execution report" width="640" />

### Create keyspaces and tables

<img src="docs/images/create-table.gif" alt="Create table" width="640" />

### Run parametrized queries

<img src="docs/images/parametrized-query.gif" alt="Running a parametrized query" width="640" />

### Save and reuse queries

<img src="docs/images/saved-query.gif" alt="Saving and reopening a query" width="640" />

### Get back to earlier queries

<img src="docs/images/query-history.png" alt="The History list of the CQL editor" width="640" />

### See a table's CQL

<img src="docs/images/show-table-def2.png" alt="The CREATE TABLE statement of a table" width="640" />

### See when cells were written and when they expire

<img src="docs/images/show-ttl1.png" alt="TTL and write time under each cell of the data grid" width="640" />

### Export tables and query results

<img src="docs/images/export2.png" alt="The Export menu above the data grid" width="640" />

### Work with map columns

<img src="docs/images/map-schema.gif" alt="Picking a map key from the defined keys" width="640" />

</div>

---

## Features

| Feature                          | Description                                                                            |
|----------------------------------|----------------------------------------------------------------------------------------|
| **Connection Profiles**          | Save and switch clusters, with auth, SSL, consistency, timeout, and protocol settings. |
| **Profile Import**               | Import connection profiles from a JSON file or pasted JSON.                            |
| **Read-only Profiles**           | Browse production safely: only SELECT, USE and LIST run; writes are refused.           |
| **Per-tab Connections**          | Each browser tab has its own connection, so you can use several clusters at once.      |
| **Datacenter-aware Routing**     | Prefer a selected local DC and fall back to remote DCs when necessary.                 |
| **DC Validation & Autocomplete** | Discover available datacenters and prevent invalid DC configuration.                   |
| **Schema Browser**               | Search keyspaces and tables, see partition and clustering keys, and star favorites.    |
| **Show CQL**                     | See the CREATE statements of a table, view or keyspace, like `cqlsh DESCRIBE`.         |
| **Create Keyspaces & Tables**    | Guided dialogs with validation, a live CQL preview, and built-in help.                 |
| **Alter, Truncate & Drop**       | Change columns, options and replication; truncate or drop after typing the name.       |
| **Materialized Views**           | Browse views like tables (read-only), with their base table and `WHERE` clause.        |
| **Keyspace Panel**               | See replication, user-defined types, functions and aggregates, each with its CQL.      |
| **Indexes**                      | List, create (secondary or SAI) and drop indexes; see when a filter needs one.         |
| **Data Browser**                 | Page through rows, filter by column (including map keys and values), and sort.         |
| **TTL & Write Time**             | See when each cell was written and when it expires; include them in copies and files.  |
| **Copy Results**                 | Copy rows from the grid or the CQL results as MD, CSV, TSV, or JSON.                   |
| **Export to a File**             | Download a whole table, a filtered view or a query's result as CSV, TSV, JSON, NDJSON. |
| **Schema-aware CRUD**            | Insert, update, and delete rows through forms built from the table schema.             |
| **Collection Editors**           | Edit map, list, and set columns entry by entry, with type-aware inputs.                |
| **UDT & Tuple Editors**          | Edit user-defined types and tuples field by field, nested ones included.               |
| **Prepared Statements**          | Values are always bound as parameters, never pasted into the CQL text.                 |
| **CQL Editor**                   | Monaco editor with completion; run many statements with a per-statement report.        |
| **Parametrized Queries**         | Use `:name` placeholders, bound as typed parameters.                                   |
| **Consistency per Query**        | Run a query at another consistency or serial consistency without editing the profile.  |
| **Query Tracing**                | Trace a run: the coordinator, duration and each step on every node, slow ones marked.  |
| **Query History**                | Every run is kept per profile: search it, reopen a query with its parameters, save it. |
| **Saved Queries**                | Save, reopen, and edit queries; share them with JSON export and import.                |
| **CQL Formatting**               | Reformat a query for readability with one click.                                       |
| **Column Customization**         | Hide columns, show text as JSON or enum, and define key schemas for map columns.       |
| **Keyboard Shortcuts**           | Jump to keyspaces and tables, run queries, and more (`/` for the list).                |
| **Shared Configuration**         | Keep settings in files, SQLite, PostgreSQL, MySQL/MariaDB, or Firestore.               |
| **Automatic Upgrades**           | Older configurations are backed up and migrated at startup.                            |
| **Light & Dark Themes**          | Light, Dark, or follow the operating system.                                           |
| **Docker & Kubernetes**          | Run locally, in Docker or Docker Compose, or on Kubernetes with the Helm chart.        |
| **Open Source**                  | MIT licensed and built for community contribution.                                     |

---

## Quick Start

```bash
docker run --rm --name kassandra --publish 8501:8501 --volume "$HOME/.kassandra:/root/.kassandra" hedayati/kassandra
```

---

## Why Kassandra?

`cqlsh` is excellent when you know the exact query you want to run.

Kassandra is for the other moments: exploring an unfamiliar schema, checking a row, editing data, switching between
clusters, or simply seeing what's inside Cassandra without writing a query first.

---

## Stack

- **Server:** Node.js + Express + TypeScript, using the official DataStax `cassandra-driver`.
- **Client:** React 19 + TypeScript + Vite + Tailwind CSS, with TanStack Query for server state and Zustand for
  client state.
- **Single process:** Express serves the API and the built React SPA on one port.

```shell
nvm install v26
nvm use v26.8.1 # whatever version installed
```

The previous Python/Streamlit implementation lives under [`legacy/`](legacy) for reference.

## Develop

```bash
npm install
npm run dev      # runs the server (8501) and the Vite dev server (5173) in parallel
```

Open http://localhost:5173; Vite proxies `/api` to the server on 8501.

## Build & run

```bash
npm run build
npm start    # serves API + built SPA on http://127.0.0.1:8501
```

## Docker

```bash
docker build -t kassandra .
docker run -p 8501:8501 kassandra
```

To launch Kassandra together with a local Cassandra, pick where Kassandra keeps its configuration with a profile:

```bash
docker compose --profile file up --build        # JSON files (also: sqlite, postgres, mysql, firestore)
```

The `postgres`, `mysql` and `firestore` profiles also start that database or the Firestore emulator. The configuration
is temporary unless you set `KASSANDRA_DATA` (and `POSTGRES_DATA` / `MYSQL_DATA`) to a local folder; see
[Docker Compose](docs/index.md#docker-compose).

## Configuration

Kassandra keeps connection profiles, favorite keyspaces, saved queries and column settings on the server. The first time
it starts it asks where to keep them; the gear icon at the bottom of the sidebar reopens that **Configuration** page,
which also has the **Appearance** setting (Light, Dark or System).

| Storage backend          | Set on the Configuration page, or fix it with                                 |
|--------------------------|-------------------------------------------------------------------------------|
| **JSON files** (default) | `KASSANDRA_HOME` (default `~/.kassandra`)                                     |
| **SQLite**               | `KASSANDRA_STORAGE=sqlite`, `KASSANDRA_SQLITE_PATH`                           |
| **PostgreSQL**           | `KASSANDRA_STORAGE=postgres`, `KASSANDRA_DB_URL`, `KASSANDRA_DB_SCHEMA`       |
| **MySQL / MariaDB**      | `KASSANDRA_STORAGE=mysql`, `KASSANDRA_DB_URL`                                 |
| **Firebase (Firestore)** | `KASSANDRA_STORAGE=firestore`, `KASSANDRA_FIRESTORE_*`                        |

Switching copies the current configuration into an empty storage and leaves the old one in place. PostgreSQL, MySQL and
Firestore can be shared by a whole team. Passwords and service-account keys stay on the server. Older configurations
are upgraded automatically at startup. The query history keeps the latest 200 runs per profile
(`KASSANDRA_HISTORY_LIMIT`); set `KASSANDRA_HISTORY_VALUES=false` to leave parameter values out of it. See
[Configuration](docs/index.md#configuration) in the user guide for details.

### Datacenter selection

Each connection profile has an optional **Local datacenter** field. When set, the driver uses a DC-aware load-balancing
policy: queries route to nodes in the named DC first, and only fall back to remote DCs if the local one becomes
unreachable.

Useful for:

- **Local-first reads** to minimize cross-region latency.
- **Compliance / data residency** requirements that pin reads to a specific region.
- **Failover testing** of how the app behaves when a DC is down.

If you set a DC that doesn't exist in the cluster, the app refuses to connect and shows the list of available DC names;
no silent fallback. Leaving the field empty preserves the prior behavior (plain round-robin over the configured contact
points, no DC preference).

The form auto-completes the field from the currently-connected cluster's DC list (visible while editing if you're
already connected to a cluster), so you don't have to memorize names. Programmatically, the list is also exposed at
`GET /api/profiles/datacenters` while connected.

See [docs/index.md](docs/index.md) for the user guide and the [v1.8.0 release notes](docs/release-notes/v1.8.0.md) for the latest changes.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT; see [LICENSE](LICENSE).
