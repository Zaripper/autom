import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CsvStockProvider, parseCsv } from '../src/stock/csv.js';

describe('csv stock provider', () => {
  const stock = new CsvStockProvider(new URL('../data/stock.sample.csv', import.meta.url).pathname);

  it('finds products ignoring accents and case, across languages', async () => {
    expect((await stock.search('SWEAT capuche', 3))[0]?.sku).toBe('HDY-GRY-L');
    expect((await stock.search('backpack', 3))[0]?.sku).toBe('BAG-BRN-01');
    expect((await stock.search('baskets bleues 42', 3))[0]?.sku).toBe('SNK-BLU-42');
  });
  it('looks up by sku and returns null for unknown ones', async () => {
    expect((await stock.get('snk-blu-42'))?.price).toBe(6500);
    expect(await stock.get('nope')).toBeNull();
  });
  it('handles quoted commas, escaped quotes and CRLF', () => {
    expect(parseCsv('a,b\r\n"x, y","say ""hi"""\r\n')).toEqual([['a', 'b'], ['x, y', 'say "hi"']]);
  });
  it('picks up edits to the file without a restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'autom-'));
    const file = join(dir, 's.csv');
    writeFileSync(file, 'sku,name,price,quantity\nA,Alpha,10,1\n');
    const s = new CsvStockProvider(file);
    expect((await s.get('A'))?.quantity).toBe(1);
    await new Promise((r) => setTimeout(r, 15));
    writeFileSync(file, 'sku,name,price,quantity\nA,Alpha,10,7\n');
    expect((await s.get('A'))?.quantity).toBe(7);
  });
  it('explains a CSV with missing columns', () => {
    const dir = mkdtempSync(join(tmpdir(), 'autom-'));
    const file = join(dir, 'bad.csv');
    writeFileSync(file, 'sku,name\nA,Alpha\n');
    expect(() => new CsvStockProvider(file)).toThrow(/"price" column/);
  });
});
