import { Bus } from '../src/bus.js';
import { OrderService } from '../src/orders.js';
import type { StockProvider } from '../src/stock/provider.js';
import { Store } from '../src/store.js';
import type { Product } from '../src/types.js';

export class FakeStock implements StockProvider {
  constructor(public products: Product[]) {}
  async search(q: string, limit: number) {
    return this.products.filter((p) => p.name.toLowerCase().includes(q.toLowerCase())).slice(0, limit);
  }
  async get(sku: string) {
    return this.products.find((p) => p.sku === sku) ?? null;
  }
}

export const sneakers: Product = { sku: 'SNK-42', name: 'Blue sneakers 42', price: 6500, quantity: 3 };
export const tshirt: Product = { sku: 'TSH-M', name: 'Black t-shirt M', price: 1800, quantity: 10 };

export function setup(products: Product[] = [{ ...sneakers }, { ...tshirt }]) {
  const store = new Store(':memory:');
  const bus = new Bus();
  const stock = new FakeStock(products);
  const orders = new OrderService(store, stock, bus, 'DZD');
  const { conversation } = store.upsertConversation('instagram', 'cust-1', 'page-1');
  const events: unknown[] = [];
  bus.subscribe((e) => events.push(e));
  return { store, bus, stock, orders, conv: conversation, events };
}

export const details = { customerName: 'Sara Benali', phone: '0555 12 34 56', deliveryAddress: '12 rue Didouche Mourad, Annaba' };
