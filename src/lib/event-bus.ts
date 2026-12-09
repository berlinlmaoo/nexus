import { EventEmitter } from "events"

// Global event bus for server-side communication between
// App Router API routes and the Pages API Socket.IO server.
// API routes publish events here; the socket server subscribes
// and broadcasts to connected clients.

// Blue-green (race audit 16 Oct 2026, M19): two app processes share one database and a socket is attached to
// only one of them, so an event emitted in one process never reached the sockets of the other (a write served
// by the old slot just after a switch, or by the new slot while tabs were still on the old one). Every
// BUS_EVENTS emit is therefore also handed to the cross-process bridge (lib/realtime-bridge.ts, Postgres
// NOTIFY), which re-delivers it in the OTHER process with `deliverRemote`. A socket lives in exactly one
// process, so each client still gets each event once. Nothing is published until the bridge installs its
// hook (instrumentation.ts): tests and scripts stay in-process.
type BusPublish = (event: string, data: unknown) => void

const globalForBus = globalThis as unknown as { __eventBus?: BusEmitter; __busPublish?: BusPublish | null }

const BRIDGED = new Set<string>()

class BusEmitter extends EventEmitter {
  /** True while an event from the other process is delivered here: never published back. */
  private remote = false

  emit(event: string | symbol, ...args: unknown[]): boolean {
    const delivered = super.emit(event, ...args)
    const publish = globalForBus.__busPublish
    if (publish && !this.remote && typeof event === "string" && BRIDGED.has(event)) {
      try { publish(event, args[0]) } catch { /* the bridge never fails a write */ }
    }
    return delivered
  }

  /** Deliver an event published by another process to this process's listeners only. */
  deliverRemote(event: string, data: unknown): void {
    if (!BRIDGED.has(event)) return
    this.remote = true
    try { super.emit(event, data) } finally { this.remote = false }
  }
}

export const eventBus: BusEmitter = globalForBus.__eventBus ?? new BusEmitter()

/** Installed by lib/realtime-bridge.ts; null turns publishing off. */
export function setBusPublisher(fn: BusPublish | null): void {
  globalForBus.__busPublish = fn
}

if (!globalForBus.__eventBus) {
  eventBus.setMaxListeners(50)
  globalForBus.__eventBus = eventBus
}

// Event name constants
export const BUS_EVENTS = {
  TASK_CREATED: "task-created",
  TASK_UPDATED: "task-updated",
  TASK_DELETED: "task-deleted",
  COMMENT_ADDED: "comment-added",
  NOTIFICATION: "notification",
  SPRINT_UPDATED: "sprint-updated",
  MESSAGE_CREATED: "message-created",
  /** A conversation changed for these users (new message, read, mute, membership) → `user:<id>` rooms. */
  CONVERSATION_UPDATED: "conversation-updated",
  /** People left a conversation: their sockets must leave `conversation:<id>`. */
  CONVERSATION_MEMBERSHIP: "conversation-membership",
  SHEET_CELLS: "sheet-cells",
  SHEET_STRUCTURE: "sheet-structure",
  /** Projects or folders of a workspace changed → `workspace:<id>` (+ named `user:<id>`) rooms. An invalidation ping, no data. */
  WORKSPACE_CHANGED: "workspace-changed",
  /** An audit row was written (or a restore landed) → the server-assigned `audit` room. No data. */
  AUDIT_CHANGED: "audit-changed",
  /** A deal of a Pipeline Dashboard project changed → the `project:<id>` room. Ids only (owner, 9 Oct 2026). */
  PIPELINE_CHANGED: "pipeline-changed",
  /** An event or target of an Outlet Sales Dashboard project changed → the `project:<id>` room. Ids only (owner, 10 Oct 2026). */
  OUTLET_SALES_CHANGED: "outlet-sales-changed",
  /** A day, target or platform of a Social Media Report project changed → the `project:<id>` room. Ids only (owner, 14 Oct 2026). */
  SOCIAL_MEDIA_CHANGED: "social-media-changed",
  /** A project's automations or their run log changed → the `project:<id>` room. Ids only (12 Oct 2026). */
  AUTOMATIONS_CHANGED: "automations-changed",
  /** A doc's body or header changed → `project:<id>` ("doc-changed", ids only) for lists and open pages (block editor, 12 Oct 2026). */
  DOC_CHANGED: "doc-changed",
  /** A block-editor body was written outside its live room (REST save, an app) → that room reloads (lib/collab-rooms.ts). */
  COLLAB_EXTERNAL_WRITE: "collab-external-write",
  /**
   * Someone's access to a project changed (removed, level changed, out of the workspace, offboarded): the
   * socket server re-checks those users' open project/sheet/live-page rooms at once and takes them out or
   * down to read-only (13 Oct 2026, realtime bugs 1-2). `projectId` null = every project; `userIds` null =
   * everyone in that project's rooms.
   */
  ACCESS_CHANGED: "access-changed",
  /** A form got a response (or lost one) → `project:<id>` ("form-responses-changed", ids only). */
  FORM_RESPONSES_CHANGED: "form-responses-changed",
  /**
   * A form's builder content changed (live co-editing, 19 Oct 2026): `form-ops` { formId, version, kind, ops, actor,
   * originTab, form } → room `form:<id>` (Can edit and up). lib/form-coedit-server.ts.
   */
  FORM_OPS: "form-ops",
  /** A GIDEON answer was billed (or the person's credits changed) → `user:<id>` ("gideon-credits", their own summary). */
  GIDEON_CREDITS: "gideon-credits",
  /** A personal reminder was made, cancelled or went off (18 Oct 2026): `reminders-changed` { id } to user:<id>. */
  REMINDERS_CHANGED: "reminders-changed",
  /** A GIDEON tier became unavailable or came back (Model 0 lends the GPU to the meeting transcriber) → every socket. */
  GIDEON_TIERS: "gideon-tiers",
  /** GIDEON performance panel (18 Oct 2026): a GPU sample { kind: "gpu", live }, or a ping { kind: "runs" | "alerts" } → room `gideon:perf` (BoD+). */
  GIDEON_PERF: "gideon-perf",
  /** A meeting recording moved (status/progress/edit/apply/delete) → its uploader's `user:<id>` + its `project:<id>`. Ids only. */
  MEETING_CHANGED: "meeting-changed",
  /** Someone's presence status changed (lib/presence.ts, 19 Oct 2026) → every `workspace:<id>` room they are in + their `user:<id>`. */
  PRESENCE_CHANGED: "presence-changed",
  /**
   * An attendance write by this person (a request reviewed or cancelled, an offsite check-out reviewed, an override,
   * a correction, a day-off grant) → `attendance-changed` { kind, id } to their own `user:<id>` room, so their OTHER
   * devices/tabs drop the Approve/Reject they already used (QA final 19 Oct 2026, C-17). Ids only.
   */
  ATTENDANCE_CHANGED: "attendance-changed",
  /**
   * Someone's attendance moved (check-in/out, auto check-out, an edit, a decision, a day-off/deduction write) →
   * `attendance-board-changed` { userIds, dates } to the `user:<id>` room of each person who may SEE it (BoD/OAA,
   * their approver; lib/attendance-broadcast.ts), folded per viewer to <= 1/s. Ids only.
   */
  ATTENDANCE_BOARD_CHANGED: "attendance-board-changed",
  /** XP changed for these people (coalesced, lib/xp-realtime.ts) → `xp-changed` { userIds } to their `workspace:<id>` rooms (C-D2). */
  XP_CHANGED: "xp-changed",
  /**
   * Something inside a project changed that no other event covers (project realtime gaps, 19 Oct 2026):
   * `project-changed` { projectId, kind, id, actorId } -> the `project:<id>` room (members only). Ids only;
   * receivers refetch through the API. Folded per (project, kind, id) on the socket server. lib/project-realtime.ts.
   */
  PROJECT_CHANGED: "project-changed",
  /**
   * A support ticket changed (filed, status, a reply incl. GIDEON's, an attendance correction) -> `complaint-changed`
   * { id, kind } to the reporter's `user:<id>` + every BoD/OAA of its workspace (19 Oct 2026). lib/complaint-realtime.ts.
   */
  COMPLAINT_CHANGED: "complaint-changed",
  /**
   * Sessions of this user were signed out (logout, Settings > Active sessions, a sessionVersion bump):
   * { userId, sids } ends the sockets of those sessions, { userId, exceptSid } every socket of the user but
   * that session's. Server-side only (pages/api/socket.ts); nothing is sent to clients. lib/user-sessions.ts.
   */
  SESSIONS_ENDED: "sessions-ended",
} as const

/** Events of this process only (never bridged). */
export const LOCAL_EVENTS = {
  /** The bridge (lib/realtime-bridge.ts) is listening (again): whatever it carried while down was lost. */
  BRIDGE_UP: "realtime-bridge-up",
} as const

// Every named event crosses processes (lib/realtime-bridge.ts).
for (const name of Object.values(BUS_EVENTS)) BRIDGED.add(name)
