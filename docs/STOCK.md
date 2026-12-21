# Connecting your stock software

autom needs to ask two questions of your stock: "which products match these words?" and "what is the exact price and quantity of this SKU?".
Everything else is up to you.

## Option A: CSV file (fastest)

If your software can export products to CSV or Excel on a schedule, point autom at the file:

```
STOCK_PROVIDER=csv
STOCK_CSV_PATH=C:/stock/export.csv
```

Columns: `sku,name,price,quantity,description` (header row required, `description` optional). The file is re-read whenever it changes.
Keep the export fresh, since quantities are only as current as the file.

## Option B: your own adapter (live data)

```
STOCK_PROVIDER=command
STOCK_COMMAND=node
STOCK_COMMAND_ARGS=["scripts/stock-adapter.mjs"]
```

autom runs the command (no shell) with:

| Call | Must print on stdout |
| --- | --- |
| `<command> search "<words>" <limit>` | a JSON array of products, best match first |
| `<command> get "<sku>"` | one JSON product, or `null` |

A product is `{ "sku": "A1", "name": "Blue shoes 42", "price": 6500, "quantity": 3, "description": "optional" }`.
Copy `scripts/stock-adapter.example.mjs` to `scripts/stock-adapter.mjs` and implement `loadProducts()`.
Print nothing but the JSON, exit non-zero on failure.

Ways to implement `loadProducts()` for a desktop program, from most to least pleasant:
1. The software has a local HTTP API or command-line export: call it.
2. It stores data in a database file (SQLite, Access `.mdb`/`.accdb`, Firebird, `.dbf`...): read it with a read-only connection or a copy of the file, so you never lock or corrupt the live database.
3. It only has a manual export: use Option A.

Never write to the stock software's database from autom.

## Using Claude Code to build the adapter

Open Claude Code in this repository on the machine where the stock software is installed and ask, for example:

> Find out how the stock software installed on this computer stores its products and prices. Implement scripts/stock-adapter.mjs
> following docs/STOCK.md, read-only, and add a test with a small fixture. Show me a sample of the output before you finish.

`CLAUDE.md` already tells it the rules of the project.
