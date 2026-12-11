/**
 * "What's new", once per NEXUS version after sign-in: the web side of iOS `WhatsNew.swift` and Android
 * `feature/whatsnew/WhatsNew.kt` (parity, owner decision 10 Dec 2026). The same entries, in the same order and the
 * same three tiers as iOS: `headline` is something you do differently tomorrow (a card with a body), `also` is
 * worth knowing in one line, `fix` is "the thing that annoyed you is gone".
 *
 * The English text is the dictionary key (lib/lang.ts); the Indonesian lives in i18n/id-whats-new.ts. Copy follows
 * iOS word for word except where the web's copy rules differ (no em dash) or where iOS says "this phone".
 *
 * No React and no "@/" imports, so `whats-new.test.mjs` runs it under plain node.
 */

/** The NEXUS release the web is on. iOS reads CFBundleShortVersionString, Android versionName; the web has no
 *  build number of its own, so it follows the release the apps ship (lib/web-launch.ts holds 0.1.7 back). Bump it
 *  together with the entries below when the web moves to the next release. */
export const WHATS_NEW_VERSION = "0.1.6";

export type WhatsNewKind = "headline" | "also" | "fix";

/** Lucide icon names, mapped to components in components/WhatsNewDialog.tsx (kept out of here for node tests). */
export type WhatsNewIcon =
  | "hand"
  | "clock"
  | "wifiOff"
  | "chart"
  | "userPlus"
  | "mapPin"
  | "permit"
  | "checklist"
  | "building"
  | "laptop"
  | "paperclip"
  | "calendar"
  | "location"
  | "office"
  | "lock"
  | "mail"
  | "check";

export type WhatsNewEntry = {
  kind: WhatsNewKind;
  icon: WhatsNewIcon;
  title: string;
  body?: string;
};

export type WhatsNewFlags = {
  /** Server switch flags.outsideAutoCheckout (/api/app/config): off since 8 Oct 2026. While off, the notes must not
   *  promise an automatic check-out (iOS reads the same flag). */
  outsideAutoCheckout?: boolean;
};

const TRAIL_WITH_AUTO_CHECKOUT =
  "Between check-in and check-out, NEXUS checks where you are about once an hour, so a day at the office shows as one. Leave the office area and it records your route while you're out of the office, and tells you straight away how long you have before the automatic check-out. Nothing before check-in, nothing after check-out. Out for a while? You get reminders with a File a permit button. After 2 hours 30 minutes outside without a permit, you are checked out offsite automatically, pending your approver.";
const TRAIL_WITHOUT_AUTO_CHECKOUT =
  "Between check-in and check-out, NEXUS checks where you are about once an hour, so a day at the office shows as one. Leave the office area and it records your route while you're out of the office, and your Lock Screen shows since when. Nothing before check-in, nothing after check-out. Out for a while? You get reminders with a File a permit button: if it's for work, file one.";

function v016(flags: WhatsNewFlags): WhatsNewEntry[] {
  return [
    {
      kind: "headline",
      icon: "hand",
      title: "One button for the whole day",
      body: "Check in and check out are now one button. The face check, finding your location and sending all happen inside it, and it tells you exactly what went wrong if something does.",
    },
    {
      kind: "headline",
      icon: "clock",
      title: "Time left, right on Home",
      body: "Once you check in, Home shows how long your working day has left: nine hours from check-in on Flexi, until your shift ends otherwise. Tap it to open Attendance.",
    },
    {
      kind: "headline",
      icon: "wifiOff",
      title: "NEXUS opens with no signal",
      body: "Your projects, their tasks and files, today's attendance, the attendance board, your requests and your selfies are kept on your phone and refreshed in the background. On a site with no bars it all still opens, with a line saying when it was saved. Files download on Wi-Fi only unless you switch it on in Settings.",
    },
    {
      kind: "headline",
      icon: "chart",
      title: "Reports, about you",
      body: "Reports now shows your own period, 28th to 27th: tasks done and done on time, what's overdue, your attendance and your XP, each compared with last period. Managers also see their team, one person at a time.",
    },
    {
      kind: "headline",
      icon: "userPlus",
      title: "Sign up, reset and change email in the app",
      body: "Create an account right here with your company's workspace code. Forgot your password? Reset it from the sign-in screen. Changed email? Update it in Settings with a code sent to the new address.",
    },
    {
      kind: "headline",
      icon: "mapPin",
      title: "Where you work, only during work hours",
      body: flags.outsideAutoCheckout ? TRAIL_WITH_AUTO_CHECKOUT : TRAIL_WITHOUT_AUTO_CHECKOUT,
    },
    {
      kind: "headline",
      icon: "permit",
      title: "Permits carry their proof",
      body: "Pick Permit and your location is taken and locked on screen, with a photo from the camera or your library. Your approver sees where and when you filed it, without having to ask.",
    },
    {
      kind: "headline",
      icon: "checklist",
      title: "The request form only offers what you can actually use",
      body: "Annual leave appears when you have days left, public holiday when there is an allowance this month. Sick and permit are a single date and need a photo; annual leave is one range. None of them can start before today. Ask for more day-off days than you have left and it says so before you send, not after.",
    },
    {
      kind: "headline",
      icon: "building",
      title: "Your attendance card says which office you're at",
      body: "Where it used to count the company's offices, it now finds the nearest one and tells you whether you're inside its check-in area or how far off you are.",
    },
    {
      kind: "headline",
      icon: "laptop",
      title: "NEXUS on your Mac, same version",
      body: "The Mac app and the phone app now carry the same version number, so there is one number to quote when something breaks. On the Mac you can take a photo with the webcam for chats, tickets and forms. Attendance still happens on your phone: it needs the face check.",
    },
    {
      kind: "headline",
      icon: "paperclip",
      title: "Attachments open everywhere",
      body: "Choose files did nothing on iPad and on most phones; now it opens, and a form or a sick note can come straight from the camera or your photos. A permit's photo is no longer filed under a sick note's name.",
    },
    {
      kind: "also",
      icon: "calendar",
      title: "Annual leave: tap the first day and the last, up to the days you have left",
    },
    {
      kind: "also",
      icon: "location",
      title:
        "Check-in needs location set to Always with Precise Location on, and the app shows you where to switch it",
    },
    {
      kind: "also",
      icon: "office",
      title: "Moving to another office still counts as at the office, and the card says which one",
    },
    {
      kind: "also",
      icon: "lock",
      title:
        "Signing out waits until you check out, and signing out now ends your session everywhere it was copied",
    },
    {
      kind: "also",
      icon: "mail",
      title: "Changing your email asks for your password, and your old address is told",
    },
  ];
}

/** Keyed by version, like iOS `WhatsNew.entries(for:)`. A version with no entries shows nothing, so a release
 *  without notes is silent rather than broken. */
export function whatsNewEntries(version: string, flags: WhatsNewFlags = {}): WhatsNewEntry[] {
  switch (version) {
    case "0.1.6":
      return v016(flags);
    default:
      return [];
  }
}

/** localStorage key holding the last version this person was shown in this browser. Per user as well as per
 *  browser (iOS/Android keep one value per device: there a device is one person, a shared office browser is not). */
export function seenKey(userId: string): string {
  return `nexus-whatsnew-seen:${userId}`;
}

type StorageLike = Pick<Storage, "getItem" | "setItem">;

/**
 * Closed in this page, per person and version, whatever storage did. Storage is the cross-reload memory and can
 * fail on write (quota full) while reads still work: without this the closed dialog would read "due" again, stay
 * open and keep the start-up turn from the promo behind it (Argus, PR #14).
 */
const dismissedHere = new Set<string>();
const dismissKey = (userId: string, version: string) => `${userId}\n${version}`;

/** Due when this version has notes and this person has not been shown them in this browser (Android `due`).
 *  Storage that throws (some privacy modes) means "not due": an unrememberable dialog would come back on every
 *  load, and the menu entry still opens it. */
export function whatsNewDue(
  storage: StorageLike | null | undefined,
  userId: string,
  version: string = WHATS_NEW_VERSION,
): boolean {
  if (!userId || whatsNewEntries(version).length === 0 || !storage) return false;
  if (dismissedHere.has(dismissKey(userId, version))) return false;
  try {
    return storage.getItem(seenKey(userId)) !== version;
  } catch {
    return false;
  }
}

/**
 * What the start-up queue is told (lib/modal-queue.ts), worked out in the same render as the profile it reads. It
 * must never say "idle" before it knows: a modal behind it that already wants the turn (the App Store promo) would
 * take it, and a turn once taken is kept until that modal closes. So: still loading, "pending" (holds the promo
 * back); signed-in profile known, "want" or "idle" straight away.
 */
export function whatsNewQueueState(input: {
  profilePending: boolean;
  user: { id: string; onboardedAt?: string | null; avatar?: string | null } | null | undefined;
  storage: StorageLike | null | undefined;
  version?: string;
}): "want" | "pending" | "idle" {
  if (input.profilePending) return "pending";
  const user = input.user;
  if (!user?.id) return "idle";
  // The first-run wizard (OnboardingWizard: no onboarding yet or no photo) comes first and is not dismissable;
  // the notes wait for it rather than open underneath it, and become due once the profile says it is done.
  if (!(user.onboardedAt && user.avatar)) return "idle";
  return whatsNewDue(input.storage, user.id, input.version) ? "want" : "idle";
}

/** Remembers that this person has seen this version's notes (Android `seen`, iOS onDismiss): at once for this page,
 *  and in storage for the next load when storage takes the write. */
export function markWhatsNewSeen(
  storage: StorageLike | null | undefined,
  userId: string,
  version: string = WHATS_NEW_VERSION,
): void {
  if (!userId) return;
  dismissedHere.add(dismissKey(userId, version));
  if (!storage) return;
  try {
    storage.setItem(seenKey(userId), version);
  } catch {
    /* nothing to remember it with */
  }
}

/** Opens "What's new" from anywhere (sidebar footer, More sheet), like the shortcut list; WhatsNewHost listens. */
export const OPEN_WHATS_NEW_EVENT = "nexus:open-whats-new";
export function openWhatsNew(): void {
  window.dispatchEvent(new Event(OPEN_WHATS_NEW_EVENT));
}
