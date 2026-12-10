import { useEffect, useSyncExternalStore } from "react";
import type { ModalState } from "@/lib/modal-queue-core";
import { createModalQueue } from "@/lib/modal-queue-core";

/**
 * One app-level modal at a time (QA final 19 Oct 2026, C-D1: the App Store promo and "XP cut" opened on top
 * of each other on the first visit).
 *
 * Each start-up modal reports whether it wants to show ("want"), is still loading what decides that
 * ("pending"), or has nothing to show ("idle"). The modal with the lowest order among the wanting/pending
 * ones gets the turn — but only once it actually wants it: a pending modal ahead in the queue holds the
 * ones behind it back, so a promo never flashes up and then vanishes when the XP alert's data arrives.
 * The modal on screen keeps its turn until it closes (no pre-emption).
 *
 * Order (lower first): XP cut 10 · announcement / warning letter 20 · attendance reminder 30 · What's new 35 ·
 * App Store 40. What's new comes once per version, so it goes before the promo that returns every visit.
 * iOS/Android follow the same order for their start-up sheets.
 */

export type { ModalState };
export const MODAL_ORDER = { xpPenalty: 10, announcement: 20, attendanceReminder: 30, whatsNew: 35, appStore: 40 } as const;

/** The app's one queue (the rules live in modal-queue-core.ts, unchanged when they moved there). */
const queue = createModalQueue();

/** True when this modal may be on screen now. */
export function useModalTurn(id: keyof typeof MODAL_ORDER, state: ModalState): boolean {
  useEffect(() => {
    queue.set(id, MODAL_ORDER[id], state);
  }, [id, state]);
  useEffect(() => () => { queue.remove(id); }, [id]);
  return useSyncExternalStore(queue.subscribe, () => queue.holder() === id, () => false);
}
