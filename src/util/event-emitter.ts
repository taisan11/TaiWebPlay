export type EventMap = object;

type Listener<TPayload> = (payload: TPayload) => void;
type ListenerRegistry<TEvents extends EventMap> = {
  [K in keyof TEvents]?: Set<Listener<TEvents[K]>>;
};

export class EventEmitter<TEvents extends EventMap> {
  private listeners: ListenerRegistry<TEvents> = {};

  on<TKey extends keyof TEvents>(event: TKey, listener: Listener<TEvents[TKey]>): () => void {
    const existing = this.listeners[event] ?? new Set<Listener<TEvents[TKey]>>();
    existing.add(listener);
    this.listeners[event] = existing;
    return () => this.off(event, listener);
  }

  off<TKey extends keyof TEvents>(event: TKey, listener: Listener<TEvents[TKey]>): void {
    const existing = this.listeners[event];
    if (!existing) {
      return;
    }
    existing.delete(listener);
    if (existing.size === 0) {
      delete this.listeners[event];
    }
  }

  emit<TKey extends keyof TEvents>(event: TKey, payload: TEvents[TKey]): void {
    const existing = this.listeners[event];
    if (!existing) {
      return;
    }
    for (const listener of existing) {
      listener(payload);
    }
  }
}