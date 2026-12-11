/**
 * The start-up modal queue without React (lib/modal-queue.ts wraps the app's one instance in a hook), so the order
 * rules can be tested under plain node (whats-new.test.mjs). Semantics are documented in modal-queue.ts.
 */
export type ModalState = "want" | "pending" | "idle";

export type ModalQueue = {
  set: (id: string, order: number, state: ModalState) => void;
  remove: (id: string) => void;
  holder: () => string | null;
  subscribe: (l: () => void) => () => void;
};

export function createModalQueue(): ModalQueue {
  const entries = new Map<string, { order: number; state: ModalState }>();
  let holder: string | null = null;
  const listeners = new Set<() => void>();

  function recompute() {
    if (holder && entries.get(holder)?.state !== "want") holder = null;
    if (!holder) {
      const next = [...entries.entries()]
        .filter(([, e]) => e.state !== "idle")
        .sort((a, b) => a[1].order - b[1].order)[0];
      if (next && next[1].state === "want") holder = next[0];
    }
    listeners.forEach((l) => l());
  }

  return {
    set(id, order, state) {
      entries.set(id, { order, state });
      recompute();
    },
    remove(id) {
      entries.delete(id);
      recompute();
    },
    holder: () => holder,
    subscribe(l) {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
  };
}
