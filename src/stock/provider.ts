import type { Product } from '../types.js';

/**
 * The only thing the rest of the system knows about your stock software.
 * Prices and quantities always come from here, never from the model.
 */
export interface StockProvider {
  /** Keyword search over the catalog. Return the best matches first. */
  search(query: string, limit: number): Promise<Product[]>;
  /** Exact lookup by SKU. Return null when it does not exist. */
  get(sku: string): Promise<Product | null>;
}
