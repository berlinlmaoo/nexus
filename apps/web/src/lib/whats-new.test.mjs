// node --experimental-strip-types src/lib/whats-new.test.mjs
import assert from "node:assert/strict";
import {
  WHATS_NEW_VERSION,
  markWhatsNewSeen,
  seenKey,
  whatsNewDue,
  whatsNewEntries,
  whatsNewQueueState,
} from "./whats-new.ts";
import { createModalQueue } from "./modal-queue-core.ts";

function memory() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    map: m,
  };
}

// The current release has notes, in the iOS order: 11 headline cards, then 5 one-liners.
const entries = whatsNewEntries(WHATS_NEW_VERSION);
assert.equal(entries.length, 16);
assert.equal(entries[0].title, "One button for the whole day");
assert.deepEqual(
  entries.map((e) => e.kind),
  [...Array(11).fill("headline"), ...Array(5).fill("also")],
);
assert.ok(entries.filter((e) => e.kind === "headline").every((e) => e.body));
// Web copy rule: no em dash anywhere.
for (const e of entries) assert.ok(!`${e.title}${e.body ?? ""}`.includes("\u2014"), e.title);

// The trail entry follows the server's automatic check-out switch, off by default (as on iOS).
const trail = (flags) =>
  whatsNewEntries(WHATS_NEW_VERSION, flags).find((e) => e.icon === "mapPin").body;
assert.match(trail(), /Lock Screen/);
assert.match(trail({ outsideAutoCheckout: true }), /checked out offsite automatically/);

// A version without notes is silent.
assert.deepEqual(whatsNewEntries("9.9.9"), []);

// Once per version, per person, per browser.
const s = memory();
assert.equal(whatsNewDue(s, "u1"), true);
markWhatsNewSeen(s, "u1");
assert.equal(s.map.get(seenKey("u1")), WHATS_NEW_VERSION);
assert.equal(whatsNewDue(s, "u1"), false);
assert.equal(whatsNewDue(s, "u2"), true, "another person in the same browser still gets it");
s.setItem(seenKey("u3"), "0.1.5");
assert.equal(whatsNewDue(s, "u3"), true, "an older version seen means the new one is due");
assert.equal(whatsNewDue(s, "u1", "9.9.9"), false, "nothing to show for a version without notes");

// No user yet, no storage, or storage that throws: never due, never crashes.
assert.equal(whatsNewDue(s, ""), false);
assert.equal(whatsNewDue(null, "u1"), false);
const throwing = {
  getItem: () => {
    throw new Error("denied");
  },
  setItem: () => {
    throw new Error("denied");
  },
};
assert.equal(whatsNewDue(throwing, "u1"), false);
markWhatsNewSeen(throwing, "u1");

// Start-up queue, first visit, profile delayed while the App Store promo already waits (Argus, PR #14). Orders as in
// lib/modal-queue.ts MODAL_ORDER: What's new 35, App Store 40.
{
  const store = memory();
  const q = createModalQueue();
  const me = { id: "q1", onboardedAt: "2026-12-01T00:00:00Z", avatar: "/a.png" };
  const report = (profilePending, user) =>
    q.set("whatsNew", 35, whatsNewQueueState({ profilePending, user, storage: store }));

  // Both mount with the shell in one commit (What's new first in routes/_app.tsx; the promo reports "idle" on its
  // first commit). The profile is still loading when the promo turns "want".
  report(true, undefined);
  q.set("appStore", 40, "idle");
  q.set("appStore", 40, "want");
  assert.equal(
    whatsNewQueueState({ profilePending: true, user: undefined, storage: store }),
    "pending",
  );
  assert.equal(q.holder(), null, "a loading What's new holds the waiting promo back");

  // The profile arrives: the very next report is "want", never an "idle" in between.
  assert.equal(whatsNewQueueState({ profilePending: false, user: me, storage: store }), "want");
  report(false, me);
  assert.equal(q.holder(), "whatsNew", "What's new shows first");

  // Closed: seen is stored, What's new goes idle, and the promo gets its turn.
  markWhatsNewSeen(store, "q1");
  report(false, me);
  assert.equal(q.holder(), "appStore", "the promo shows after What's new closes");

  // Next visit (reload): nothing due, the promo is not held back.
  const q2 = createModalQueue();
  q2.set("appStore", 40, "want");
  q2.set("whatsNew", 35, whatsNewQueueState({ profilePending: false, user: me, storage: store }));
  assert.equal(q2.holder(), "appStore");
}

// Why the state is derived in the render and not set later in an effect: one "idle" between "pending" and "want"
// (the previous WhatsNewHost) hands the waiting promo the turn, and it keeps it.
{
  const q = createModalQueue();
  q.set("whatsNew", 35, "pending");
  q.set("appStore", 40, "want");
  q.set("whatsNew", 35, "idle");
  q.set("whatsNew", 35, "want");
  assert.equal(q.holder(), "appStore");
}

// Storage that reads but cannot write (quota full), or cannot even read (Argus, PR #14): closing still closes, the
// turn passes to the promo, nothing throws. The next page load falls back to what storage holds.
{
  const me = { id: "quota1", onboardedAt: "2026-12-01T00:00:00Z", avatar: "/a.png" };
  const full = {
    getItem: () => null,
    setItem: () => {
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    },
  };
  const q = createModalQueue();
  const report = () =>
    q.set("whatsNew", 35, whatsNewQueueState({ profilePending: false, user: me, storage: full }));
  report();
  q.set("appStore", 40, "want");
  assert.equal(q.holder(), "whatsNew", "quota full: What's new shows first");
  assert.doesNotThrow(() => markWhatsNewSeen(full, "quota1"));
  report();
  assert.equal(
    whatsNewQueueState({ profilePending: false, user: me, storage: full }),
    "idle",
    "closed stays closed",
  );
  assert.equal(q.holder(), "appStore", "quota full: the promo shows next");

  const unreadable = {
    getItem: () => {
      throw new DOMException("denied", "SecurityError");
    },
    setItem: () => {
      throw new DOMException("denied", "SecurityError");
    },
  };
  const reader = { id: "read1", onboardedAt: "2026-12-01T00:00:00Z", avatar: "/a.png" };
  const q2 = createModalQueue();
  q2.set("appStore", 40, "want");
  q2.set(
    "whatsNew",
    35,
    whatsNewQueueState({ profilePending: false, user: reader, storage: unreadable }),
  );
  assert.equal(
    q2.holder(),
    "appStore",
    "unreadable storage: not shown by itself, the promo is not blocked",
  );
  assert.doesNotThrow(() => markWhatsNewSeen(unreadable, "read1"));
  assert.equal(whatsNewDue(unreadable, "read1"), false);

  // Persistence across a reload still comes from storage when it works: a fresh module is a fresh page.
  const fresh = await import("./whats-new.ts?next-page-load");
  const kept = memory();
  markWhatsNewSeen(kept, "persist1");
  assert.equal(
    fresh.whatsNewDue(kept, "persist1"),
    false,
    "seen survives a reload through storage",
  );
  assert.equal(
    fresh.whatsNewDue(full, "quota1"),
    true,
    "storage never took the write: due again after a reload",
  );
}

// Other answers of the queue state.
assert.equal(
  whatsNewQueueState({ profilePending: false, user: null, storage: memory() }),
  "idle",
  "no profile (signed out / error)",
);
assert.equal(
  whatsNewQueueState({
    profilePending: false,
    user: { id: "u1", onboardedAt: null, avatar: null },
    storage: memory(),
  }),
  "idle",
  "onboarding wizard first",
);
assert.equal(
  whatsNewQueueState({
    profilePending: false,
    user: { id: "u1", onboardedAt: "x", avatar: "y" },
    storage: memory(),
    version: "9.9.9",
  }),
  "idle",
  "no notes for this version",
);

console.log("whats-new: ok");
