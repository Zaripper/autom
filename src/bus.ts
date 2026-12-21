import { EventEmitter } from 'node:events';
import type { Conversation, Order, StoredMessage } from './types.js';

export type BusEvent =
  | { type: 'order'; kind: 'proposed' | 'confirmed' | 'status'; order: Order }
  | { type: 'message'; conversationId: number; message: StoredMessage }
  | { type: 'conversation'; conversation: Conversation; reason: string }
  | { type: 'error'; where: string; message: string };

/** In-process event bus. The dashboard (SSE) and the terminal logger both listen to it. */
export class Bus {
  private emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(50);
  }

  publish(event: BusEvent): void {
    this.emitter.emit('event', event);
  }

  subscribe(fn: (event: BusEvent) => void): () => void {
    this.emitter.on('event', fn);
    return () => this.emitter.off('event', fn);
  }
}
