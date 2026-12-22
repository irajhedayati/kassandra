This tutorial provides a walkthrough of **kassandra**, a streamlined GUI designed to make managing Apache Cassandra clusters 
as painless as possible. From configuring SSL connections to handling complex map types, here is how to get the most out 
of the tool.

---

# Quick Introduction

## 1. Launch Cassandra & Kassandra
### Vanilla Containers

**Cassandra**
```bash
docker run -d --name cassandra --hostname cassandra --network cassandra -p 9042:9042 cassandra
```

**Kassandra**

```bash
docker run --name kassandra --rm \
  --env KASSANDRA_HOME=/etc/kassandra --volume "~/.kassandra:/etc/kassandra" \
  -p 8501:8501 kassandra:latest
```
### Docker Compose
In the root of the project
```shell
docker compose up
```
or
```shell
docker compose -f oci://docker.io/hedayati/kassandra:1.4 up -d
```
---

## 3. Setting Up Your Connection

Before you can query data, you need to tell kassandra where your cluster lives.

1. Open the **Manage Connections** section in the sidebar.
2. Click to edit or create a new connection.
3. **Fill in the details:**
   * **Hosts:** Enter your node IPs (e.g., `127.0.0.1` or `cassandra` if using Docker Compose).
   * **Port:** Default is usually `9042`.
   * **Authentication:** Provide your `Username` and `Password` (_cassandra_ and _cassandra_).
   * **SSL:** If your cluster requires encryption, check **SSL Enabled** and select your protocol 
   (e.g., `PROTOCOL_TLSv1_2`). You can also upload a certificate file if needed.
4. Click **Save Connection**.

Connect to the local Cassandra

<div align="center">
<!--suppress CheckImageSize -->
<img src="1.create-connection.png" alt="Create Connection" width="800" />
</div>

## 4. Connecting and Schema Navigation

Once saved, your connection will appear in the **Select Connection** dropdown.

* **Connect:** Click this to initialize the driver. Once successful, the sidebar will populate with a **Schema** section.
* **Schema Exploration:** Use the **Keyspace** and **Table** dropdowns to navigate through your database. 
  If you’ve just made changes via CQL, hit the **Refresh** button to update the list.

## 5. Using the CQL Editor

For schema creation and data changes, use the built-in **CQL Editor**.

* **Executing Queries:** Type your commands (e.g., `CREATE KEYSPACE` or `INSERT INTO`) and click **Execute Query**.
* **Multiple statements:** Separate commands with `;` to run them in order. Each run allows at most one `SELECT`.
* **Feedback:** A numbered execution report shows each statement’s outcome. Execution stops at the first failure;
earlier successful statements are not rolled back.

```sql
-- noinspection SqlNoDataSourceInspectionForFile

-- Example: Creating a shop keyspace
CREATE
KEYSPACE demo_shop 
WITH replication = {
  'class': 'SimpleStrategy', 
  'replication_factor': 1
};
```
<div align="center">

![CQL Editor](3.cql-editor.gif)

</div>

## 6. Browsing and Filtering Data

When you select a table from the sidebar, the **Data Browser** tab opens automatically.

* **Filtering:** kassandra generates dynamic filters based on your table columns (e.g., `price`, `product_id`, `name`). Enter values to narrow down your results.
* **Pagination:** Adjust the **Rows per page** at the bottom to manage large datasets.
---

# Demo Keyspace: `demo_shop`

## Create Keyspace

```sql
-- noinspection SqlNoDataSourceInspectionForFile

CREATE
KEYSPACE demo_shop
WITH replication = {
  'class': 'SimpleStrategy',
  'replication_factor': 1
};
```

## Table 1: users

Good for:

* Filtering by partition key
* Map column demo
* Insert form demo

```sql
-- noinspection SqlNoDataSourceInspectionForFile

CREATE TABLE demo_shop.users
(
    user_id    UUID,
    email      TEXT,
    full_name  TEXT,
    country    TEXT,
    created_at TIMESTAMP,
    profile    MAP<TEXT,TEXT>,
    phone_numbers LIST<TEXT>,
    PRIMARY KEY (user_id)
);
```

<div align="center">

![CQL Editor](insert.gif)

</div>

### Sample Data

```sql
INSERT INTO demo_shop.users (user_id, email, full_name, country, created_at, profile, phone_numbers)
VALUES (
        uuid(),
        'john@example.com',
        'John Carter',
        'USA',
        toTimestamp(now()),
        {'role': 'admin', 'tier': 'gold'},
        ['(514) 123-4567', '(438) 123-4567']
);

INSERT INTO demo_shop.users (user_id, email, full_name, country, created_at, profile, phone_numbers)
VALUES (
        uuid(),
        'sara@example.com',
        'Sara Smith',
        'Canada',
        toTimestamp(now()),
        {'role': 'user', 'tier': 'silver'},
        ['(514) 456-7890', '(438) 456-7890']
);

INSERT INTO demo_shop.users (user_id, email, full_name, country, created_at, profile, phone_numbers)
VALUES (
        uuid(),
        'ali@example.com',
        'Ali Reza',
        'Germany',
        toTimestamp(now()),
        {'role': 'user', 'tier': 'bronze'},
        ['(514) 789-0123']
);
```

<div align="center">

<!--suppress CheckImageSize -->
<img src="data_browser.png" alt="Data Browser" width="640" />

</div>

Great for:

* Showing map schema editor (`profile`)
* Filtering by `country`
* Extended result mode

### Edit phone numbers

If you created `demo_shop.users` with an earlier demo, add the new column before using these examples:

```sql
ALTER TABLE demo_shop.users ADD phone_numbers LIST<TEXT>;
```

Open a user row in **Data Browser**, click **Edit**, and change the `phone_numbers` items. Use **+ Add item**
to add a number or **×** to remove one. Click **Generate CQL**, review the query, and click **Execute Query**.
Refresh the data browser to see the result.

![Editing phone numbers as list items](images/list-editor.gif)

### Run several statements together

Paste this into the CQL editor. Set the `user_id` parameter type to `uuid` and its value to an existing user's ID:

```sql
UPDATE demo_shop.users
SET profile = profile + {'new_key': 'new_value'}
WHERE user_id = :user_id;

DELETE profile['tier'] FROM demo_shop.users
WHERE user_id = :user_id;

SELECT profile FROM demo_shop.users;
```

Click **Execute Query** to run all three statements in order. The report shows the update, deletion, and returned
rows separately. Paging the results runs only the SELECT again.

![Multi-statement CQL execution](images/multi-statement.png)

### Table 2: products

Good for:

* Simple browsing
* Numeric fields
* Stock updates

```sql
CREATE TABLE demo_shop.products (
    product_id UUID,
    name TEXT,
    category TEXT,
    price DECIMAL,
    stock INT,
    attributes MAP<TEXT, TEXT>,
    PRIMARY KEY (product_id)
);
```
### Sample Data

```sql
INSERT INTO demo_shop.products (product_id, name, category, price, stock, attributes)
VALUES (
  uuid(),
  'Mechanical Keyboard',
  'Electronics',
  129.99,
  45,
  {'switch': 'brown', 'layout': 'ANSI'}
);

INSERT INTO demo_shop.products (product_id, name, category, price, stock, attributes)
VALUES (
  uuid(),
  'Noise Cancelling Headphones',
  'Electronics',
  299.99,
  12,
  {'wireless': 'yes', 'battery': '30h'}
);

INSERT INTO demo_shop.products (product_id, name, category, price, stock, attributes)
VALUES (
  uuid(),
  'Standing Desk',
  'Furniture',
  499.00,
  7,
  {'material': 'bamboo', 'motor': 'dual'}
);
```
 Demo ideas:

* Update stock
* Show map editing
* Run price filter queries

### Table 3: orders (Partition + Clustering Demo)

This is perfect to demonstrate:

* Partition keys
* Clustering columns
* Paging through wide rows

```sql
CREATE TABLE demo_shop.orders (
    user_id UUID,
    order_id TIMEUUID,
    order_date TIMESTAMP,
    total DECIMAL,
    status TEXT,
    PRIMARY KEY (user_id, order_id)
) WITH CLUSTERING ORDER BY (order_id DESC);
```

### Insert Sample Orders

⚠️ First grab a user_id:

```sql
SELECT user_id FROM demo_shop.users;
```

Then insert:

```sql
INSERT INTO demo_shop.orders (user_id, order_id, order_date, total, status)
VALUES (
  9661deb5-c656-4387-8fa7-df274f13d502,
  now(),
  toTimestamp(now()),
  249.99,
  'SHIPPED'
);

INSERT INTO demo_shop.orders (user_id, order_id, order_date, total, status)
VALUES (
  9661deb5-c656-4387-8fa7-df274f13d502,
  now(),
  toTimestamp(now()),
  89.50,
  'PENDING'
);

INSERT INTO demo_shop.orders (user_id, order_id, order_date, total, status)
VALUES (
  9661deb5-c656-4387-8fa7-df274f13d502,
  now(),
  toTimestamp(now()),
  540.00,
  'DELIVERED'
);
```
 Perfect for:

* Demonstrating filtering by partition key
* Showing descending clustering order
* Extended CQL mode


## Materialized View 1: `users_by_country`

> [!WARNING]
> **Enable materialized views.** If materialized views are not enabled, you get the following message:
> ```
> Materialized views are disabled. Enable in cassandra.yaml to use.
> ```
> It is already enabled if you use the Docker Compose option.

```sql
CREATE MATERIALIZED VIEW demo_shop.users_by_country AS
    SELECT user_id, country, full_name, email, created_at, phone_numbers, profile
    FROM demo_shop.users
    WHERE country IS NOT NULL AND user_id IS NOT NULL
    PRIMARY KEY ((country), user_id)
    WITH CLUSTERING ORDER BY (user_id ASC)
    AND comment = 'Users partitioned by country (demo)';
```
