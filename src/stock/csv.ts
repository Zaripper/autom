import { readFileSync, statSync } from 'node:fs';
import type { Product } from '../types.js';
import type { StockProvider } from './provider.js';

export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const endRow = () => {
    row.push(field);
    field = '';
    if (row.some((c) => c.trim() !== '')) rows.push(row);
    row = [];
  };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      endRow();
    } else field += ch;
  }
  endRow();
  return rows;
}

export const normalize = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const tokenize = (s: string): string[] => normalize(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Reads a CSV with the columns: sku,name,price,quantity[,description]. Reloads when the file changes. */
export class CsvStockProvider implements StockProvider {
  private products: Product[] = [];
  private mtime = 0;

  constructor(private path: string) {
    this.reload();
  }

  private reload(): void {
    const m = statSync(this.path).mtimeMs;
    if (m === this.mtime) return;
    const rows = parseCsv(readFileSync(this.path, 'utf8'));
    const header = (rows.shift() ?? []).map((h) => h.trim().toLowerCase());
    const col = (n: string) => header.indexOf(n);
    for (const need of ['sku', 'name', 'price', 'quantity']) {
      if (col(need) === -1) throw new Error(`Stock CSV ${this.path} is missing the "${need}" column`);
    }
    this.products = rows.map((r) => ({
      sku: (r[col('sku')] ?? '').trim(),
      name: (r[col('name')] ?? '').trim(),
      price: Number(r[col('price')]),
      quantity: Number(r[col('quantity')]),
      description: col('description') >= 0 ? (r[col('description')] ?? '').trim() : '',
    })).filter((p) => p.sku && Number.isFinite(p.price) && Number.isFinite(p.quantity));
    this.mtime = m;
  }

  async search(query: string, limit: number): Promise<Product[]> {
    this.reload();
    const tokens = tokenize(query);
    if (tokens.length === 0) return this.products.slice(0, limit);
    return this.products
      .map((p) => {
        const hay = normalize(`${p.sku} ${p.name} ${p.description ?? ''}`);
        const hits = tokens.filter((t) => hay.includes(t)).length;
        return { p, score: hits / tokens.length };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || a.p.name.localeCompare(b.p.name))
      .slice(0, limit)
      .map((x) => x.p);
  }

  async get(sku: string): Promise<Product | null> {
    this.reload();
    const want = sku.trim().toLowerCase();
    return this.products.find((p) => p.sku.toLowerCase() === want) ?? null;
  }
}
