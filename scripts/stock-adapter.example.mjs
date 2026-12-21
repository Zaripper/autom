#!/usr/bin/env node
// Skeleton for connecting autom to your stock software.
//
// autom runs this file as a command (no shell):
//   node scripts/stock-adapter.example.mjs search "<query>" <limit>   -> JSON array of products on stdout
//   node scripts/stock-adapter.example.mjs get "<sku>"                -> one JSON product, or null
//
// A product is { sku, name, price, quantity, description? } with price in your store currency.
// Only implement loadProducts(). Keep stdout clean: it must contain only the JSON.
//
// Enable it in .env:
//   STOCK_PROVIDER=command
//   STOCK_COMMAND=node
//   STOCK_COMMAND_ARGS=["scripts/stock-adapter.mjs"]

/** TODO: read your stock software's database, export file or local API and return every product. */
async function loadProducts() {
  throw new Error('loadProducts() is not implemented yet. See docs/STOCK.md.');
}

const norm = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const [, , command, ...rest] = process.argv;
const products = await loadProducts();

if (command === 'search') {
  const [query = '', limit = '5'] = rest;
  const tokens = norm(query).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const scored = products
    .map((p) => {
      const hay = norm(`${p.sku} ${p.name} ${p.description ?? ''}`);
      return { p, score: tokens.filter((t) => hay.includes(t)).length / (tokens.length || 1) };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, Number(limit))
    .map((x) => x.p);
  process.stdout.write(JSON.stringify(scored));
} else if (command === 'get') {
  const sku = (rest[0] ?? '').toLowerCase();
  process.stdout.write(JSON.stringify(products.find((p) => String(p.sku).toLowerCase() === sku) ?? null));
} else {
  console.error('usage: search <query> <limit> | get <sku>');
  process.exit(2);
}
