// node --experimental-strip-types src/lib/whats-new.test.mjs
import assert from "node:assert/strict";
import {
  WHATS_NEW_VERSION,
  markWhatsNewSeen,
  seenKey,
  whatsNewDue,
  whatsNewEntries,
} from "./whats-new.ts";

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
s.setItem(seenKey("u1"), "0.1.5");
assert.equal(whatsNewDue(s, "u1"), true, "an older version seen means the new one is due");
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

console.log("whats-new: ok");
