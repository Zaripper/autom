import Database from 'better-sqlite3';
import type {
  Conversation,
  ConversationMode,
  MessageRole,
  Order,
  OrderItem,
  OrderStatus,
  Platform,
  StoredMessage,
} from './types.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL,
  external_id TEXT NOT NULL,
  page_id TEXT NOT NULL,
  display_name TEXT,
  mode TEXT NOT NULL DEFAULT 'bot',
  answered_up_to INTEGER NOT NULL DEFAULT 0,
  last_customer_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (platform, external_id, page_id)
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id),
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  mid TEXT UNIQUE,
  sort_key REAL NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, sort_key, id);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id),
  status TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  address TEXT NOT NULL,
  notes TEXT,
  currency TEXT NOT NULL,
  total REAL NOT NULL,
  proposed_after_message_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  confirmed_at INTEGER,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status, created_at);
CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  qty INTEGER NOT NULL,
  unit_price REAL NOT NULL
);
`;

type Row = Record<string, unknown>;

const toConversation = (r: Row): Conversation => ({
  id: r.id as number,
  platform: r.platform as Platform,
  externalId: r.external_id as string,
  pageId: r.page_id as string,
  displayName: (r.display_name as string | null) ?? null,
  mode: r.mode as ConversationMode,
  answeredUpTo: r.answered_up_to as number,
  lastCustomerAt: (r.last_customer_at as number | null) ?? null,
  createdAt: r.created_at as number,
  updatedAt: r.updated_at as number,
});

const toMessage = (r: Row): StoredMessage => ({
  id: r.id as number,
  conversationId: r.conversation_id as number,
  role: r.role as MessageRole,
  content: r.content as string,
  mid: (r.mid as string | null) ?? null,
  createdAt: r.created_at as number,
});

export interface ConversationSummary extends Conversation {
  lastContent: string | null;
  openOrders: number;
}

export interface NewOrder {
  conversationId: number;
  customerName: string;
  phone: string;
  address: string;
  notes: string | null;
  currency: string;
  total: number;
  proposedAfterMessageId: number;
  items: OrderItem[];
}

export class Store {
  readonly db: Database.Database;

  constructor(path: string) {
    this.db = new Database(path);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.db.exec(SCHEMA);
  }

  close(): void {
    this.db.close();
  }

  // ---- conversations -------------------------------------------------------

  upsertConversation(platform: Platform, externalId: string, pageId: string): { conversation: Conversation; created: boolean } {
    const now = Date.now();
    const info = this.db
      .prepare(
        `INSERT INTO conversations (platform, external_id, page_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?) ON CONFLICT (platform, external_id, page_id) DO NOTHING`,
      )
      .run(platform, externalId, pageId, now, now);
    const row = this.db
      .prepare('SELECT * FROM conversations WHERE platform = ? AND external_id = ? AND page_id = ?')
      .get(platform, externalId, pageId) as Row;
    return { conversation: toConversation(row), created: info.changes > 0 };
  }

  getConversation(id: number): Conversation | null {
    const row = this.db.prepare('SELECT * FROM conversations WHERE id = ?').get(id) as Row | undefined;
    return row ? toConversation(row) : null;
  }

  listConversations(): ConversationSummary[] {
    const rows = this.db
      .prepare(
        `SELECT c.*,
           (SELECT content FROM messages m WHERE m.conversation_id = c.id ORDER BY sort_key DESC, id DESC LIMIT 1) AS last_content,
           (SELECT COUNT(*) FROM orders o WHERE o.conversation_id = c.id AND o.status = 'confirmed') AS open_orders
         FROM conversations c ORDER BY c.updated_at DESC LIMIT 200`,
      )
      .all() as Row[];
    return rows.map((r) => ({
      ...toConversation(r),
      lastContent: (r.last_content as string | null) ?? null,
      openOrders: r.open_orders as number,
    }));
  }

  setMode(id: number, mode: ConversationMode): void {
    this.db.prepare('UPDATE conversations SET mode = ?, updated_at = ? WHERE id = ?').run(mode, Date.now(), id);
  }

  setDisplayName(id: number, name: string): void {
    this.db.prepare('UPDATE conversations SET display_name = ? WHERE id = ?').run(name, id);
  }

  markAnswered(id: number, upToMessageId: number): void {
    this.db
      .prepare('UPDATE conversations SET answered_up_to = MAX(answered_up_to, ?) WHERE id = ?')
      .run(upToMessageId, id);
  }

  hasUnanswered(id: number): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 FROM messages WHERE conversation_id = ? AND role = 'user'
         AND id > (SELECT answered_up_to FROM conversations WHERE id = ?) LIMIT 1`,
      )
      .get(id, id);
    return row !== undefined;
  }

  conversationsNeedingReply(): number[] {
    const rows = this.db
      .prepare(
        `SELECT c.id FROM conversations c WHERE c.mode = 'bot' AND EXISTS (
           SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.role = 'user' AND m.id > c.answered_up_to)`,
      )
      .all() as Row[];
    return rows.map((r) => r.id as number);
  }

  // ---- messages --------------------------------------------------------------

  /**
   * Inserts a message. Customer messages are ordered by their own id.
   * Assistant/owner messages pass `afterId` (the highest message id they were written in response to),
   * so a reply never sorts after a customer message that arrived while it was being written.
   * Returns null when the platform message id was already stored (webhook retry).
   */
  addMessage(m: {
    conversationId: number;
    role: MessageRole;
    content: string;
    mid?: string | null;
    createdAt?: number;
    afterId?: number;
  }): StoredMessage | null {
    const now = m.createdAt ?? Date.now();
    try {
      const id = this.db.transaction(() => {
        const info = this.db
          .prepare('INSERT INTO messages (conversation_id, role, content, mid, sort_key, created_at) VALUES (?, ?, ?, ?, ?, ?)')
          .run(m.conversationId, m.role, m.content, m.mid ?? null, m.afterId !== undefined ? m.afterId + 0.5 : 0, now);
        const newId = Number(info.lastInsertRowid);
        if (m.afterId === undefined) this.db.prepare('UPDATE messages SET sort_key = id WHERE id = ?').run(newId);
        if (m.role === 'user') {
          this.db.prepare('UPDATE conversations SET last_customer_at = ?, updated_at = ? WHERE id = ?').run(now, Date.now(), m.conversationId);
        } else {
          this.db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(Date.now(), m.conversationId);
        }
        return newId;
      })();
      return toMessage(this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Row);
    } catch (e) {
      const code = (e as { code?: string }).code ?? '';
      if (code.startsWith('SQLITE_CONSTRAINT') && m.mid) return null;
      throw e;
    }
  }

  recentMessages(conversationId: number, limit: number): StoredMessage[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM (SELECT * FROM messages WHERE conversation_id = ? ORDER BY sort_key DESC, id DESC LIMIT ?)
         ORDER BY sort_key ASC, id ASC`,
      )
      .all(conversationId, limit) as Row[];
    return rows.map(toMessage);
  }

  maxMessageId(conversationId: number): number {
    const row = this.db.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM messages WHERE conversation_id = ?').get(conversationId) as Row;
    return row.m as number;
  }

  userMessagesAfter(conversationId: number, afterId: number): StoredMessage[] {
    const rows = this.db
      .prepare(`SELECT * FROM messages WHERE conversation_id = ? AND role = 'user' AND id > ? ORDER BY id`)
      .all(conversationId, afterId) as Row[];
    return rows.map(toMessage);
  }

  // ---- orders ------------------------------------------------------------------

  private hydrate(row: Row): Order {
    const items = this.db
      .prepare('SELECT sku, name, qty, unit_price FROM order_items WHERE order_id = ? ORDER BY id')
      .all(row.id) as Row[];
    return {
      id: row.id as number,
      conversationId: row.conversation_id as number,
      status: row.status as OrderStatus,
      customerName: row.customer_name as string,
      phone: row.phone as string,
      address: row.address as string,
      notes: (row.notes as string | null) ?? null,
      currency: row.currency as string,
      total: row.total as number,
      proposedAfterMessageId: row.proposed_after_message_id as number,
      createdAt: row.created_at as number,
      confirmedAt: (row.confirmed_at as number | null) ?? null,
      updatedAt: row.updated_at as number,
      items: items.map((i) => ({
        sku: i.sku as string,
        name: i.name as string,
        qty: i.qty as number,
        unitPrice: i.unit_price as number,
      })),
    };
  }

  /** Creates a pending order and supersedes any older pending order of the same conversation. */
  createPendingOrder(o: NewOrder): Order {
    const now = Date.now();
    const id = this.db.transaction(() => {
      this.db
        .prepare(`UPDATE orders SET status = 'superseded', updated_at = ? WHERE conversation_id = ? AND status = 'pending_confirmation'`)
        .run(now, o.conversationId);
      const info = this.db
        .prepare(
          `INSERT INTO orders (conversation_id, status, customer_name, phone, address, notes, currency, total,
             proposed_after_message_id, created_at, updated_at)
           VALUES (?, 'pending_confirmation', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(o.conversationId, o.customerName, o.phone, o.address, o.notes, o.currency, o.total, o.proposedAfterMessageId, now, now);
      const orderId = Number(info.lastInsertRowid);
      const ins = this.db.prepare('INSERT INTO order_items (order_id, sku, name, qty, unit_price) VALUES (?, ?, ?, ?, ?)');
      for (const it of o.items) ins.run(orderId, it.sku, it.name, it.qty, it.unitPrice);
      return orderId;
    })();
    return this.getOrder(id)!;
  }

  getOrder(id: number): Order | null {
    const row = this.db.prepare('SELECT * FROM orders WHERE id = ?').get(id) as Row | undefined;
    return row ? this.hydrate(row) : null;
  }

  getPendingOrder(conversationId: number): Order | null {
    const row = this.db
      .prepare(`SELECT * FROM orders WHERE conversation_id = ? AND status = 'pending_confirmation' ORDER BY id DESC LIMIT 1`)
      .get(conversationId) as Row | undefined;
    return row ? this.hydrate(row) : null;
  }

  listOrders(statuses?: OrderStatus[]): Order[] {
    const where = statuses && statuses.length ? `WHERE status IN (${statuses.map(() => '?').join(',')})` : `WHERE status != 'superseded'`;
    const rows = this.db
      .prepare(`SELECT * FROM orders ${where} ORDER BY COALESCE(confirmed_at, created_at) DESC LIMIT 300`)
      .all(...(statuses ?? [])) as Row[];
    return rows.map((r) => this.hydrate(r));
  }

  setOrderStatus(id: number, status: OrderStatus): Order | null {
    const now = Date.now();
    this.db
      .prepare('UPDATE orders SET status = ?, updated_at = ?, confirmed_at = CASE WHEN ? = \'confirmed\' AND confirmed_at IS NULL THEN ? ELSE confirmed_at END WHERE id = ?')
      .run(status, now, status, now, id);
    return this.getOrder(id);
  }
}
