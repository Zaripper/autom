export type Platform = 'instagram' | 'messenger';
export type ConversationMode = 'bot' | 'human';
export type MessageRole = 'user' | 'assistant' | 'owner';
export type OrderStatus =
  | 'pending_confirmation'
  | 'confirmed'
  | 'fulfilled'
  | 'cancelled'
  | 'superseded';

export interface Conversation {
  id: number;
  platform: Platform;
  externalId: string;
  pageId: string;
  displayName: string | null;
  mode: ConversationMode;
  answeredUpTo: number;
  lastCustomerAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface StoredMessage {
  id: number;
  conversationId: number;
  role: MessageRole;
  content: string;
  mid: string | null;
  createdAt: number;
}

export interface OrderItem {
  sku: string;
  name: string;
  qty: number;
  unitPrice: number;
}

export interface Order {
  id: number;
  conversationId: number;
  status: OrderStatus;
  customerName: string;
  phone: string;
  address: string;
  notes: string | null;
  currency: string;
  total: number;
  proposedAfterMessageId: number;
  createdAt: number;
  confirmedAt: number | null;
  updatedAt: number;
  items: OrderItem[];
}

export interface IncomingMessage {
  platform: Platform;
  pageId: string;
  senderId: string;
  mid: string;
  text: string;
  timestamp: number;
}

export interface Product {
  sku: string;
  name: string;
  price: number;
  quantity: number;
  description?: string;
}
