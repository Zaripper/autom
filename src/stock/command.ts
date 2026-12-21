import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { Product } from '../types.js';
import type { StockProvider } from './provider.js';

const run = promisify(execFile);

const productSchema = z.object({
  sku: z.coerce.string(),
  name: z.string(),
  price: z.coerce.number(),
  quantity: z.coerce.number(),
  description: z.string().optional(),
});

/**
 * Bridge to any stock software. Runs your own executable (no shell involved) with:
 *   <command> [...args] search <query> <limit>   -> prints a JSON array of products
 *   <command> [...args] get <sku>                -> prints one JSON product, or null
 * See scripts/stock-adapter.example.mjs and docs/STOCK.md.
 */
export class CommandStockProvider implements StockProvider {
  constructor(private command: string, private args: string[]) {}

  private async exec(extra: string[]): Promise<unknown> {
    const { stdout } = await run(this.command, [...this.args, ...extra], {
      timeout: 15_000,
      maxBuffer: 5_000_000,
      windowsHide: true,
    });
    return JSON.parse(stdout);
  }

  async search(query: string, limit: number): Promise<Product[]> {
    const out = await this.exec(['search', query, String(limit)]);
    return z.array(productSchema).parse(out).slice(0, limit);
  }

  async get(sku: string): Promise<Product | null> {
    const out = await this.exec(['get', sku]);
    return out === null ? null : productSchema.parse(out);
  }
}
