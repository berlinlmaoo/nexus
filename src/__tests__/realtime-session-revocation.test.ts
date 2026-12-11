// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { createServer, type Server as HTTPServer } from "http"
import type { AddressInfo } from "net"
import { io as connect, type Socket as ClientSocket } from "socket.io-client"

// The periodic re-check of live sockets (pages/api/socket.ts revalidateSessions), fast here: read when the
// socket server module loads.
const SWEEP_MS = 400
process.env.NEXUS_SESSION_SWEEP_MS = String(SWEEP_MS)

// Session revocation on the realtime socket, end to end on a real Socket.IO server (pages/api/socket.ts)
// with real socket.io-client connections; only the database and the session cookie are faked. What it
// proves: the handshake applies the same per-session rule as the jwt callback (lib/auth.ts →
// sessionRejected): a session signed out on its own, or one older than "sign out other sessions" that
// never showed up since, is refused; a live one connects. And signing a session out closes the sockets
// of that session only (logout, Settings > Active sessions, a sessionVersion bump, the other process).

type Tok = { id: string; sid?: string; sit?: number; iat: number; exp: number; sessionVersion: number }

const m = vi.hoisted(() => ({
  users: new Map<string, { sessionsCutoffAt: Date | null; sessionVersion?: number }>(),
  // The cookie value names a token here; a real JWT is not the point.
  tokens: new Map<string, Tok>(),
  // UserSession rows by key (`token` column) and RevokedSession keys.
  rows: new Map<string, { userId: string; revoked: boolean; lastActiveAt: Date; expiresAt: Date; createdAt: Date }>(),
  revoked: new Set<string>(),
  // Session keys whose ledger read fails (the database blinking).
  failRows: new Set<string>(),
  // The periodic re-check's batch read fails while set (the database blinking).
  failSweep: false,
  // The next N reads of a user's sessionsCutoffAt alone (the check before a ledger insert) fail.
  failCutoffReads: 0,
  // A one-shot gate on that read: entered once the cutoff was read, before the row is written.
  cutoffGate: null as { entered: () => void; release: Promise<void> } | null,
  // Deleting ledger rows fails while set (the database still down for a cleanup).
  failDeletes: false,
  // Session key → a gate its next ledger read waits on, holding what it read before waiting (a stale read).
  rowGates: new Map<string, { entered: () => void; release: Promise<void> }>(),
  // A one-shot gate on the row list "sign out other sessions" reads (where revoked = false).
  listGate: null as { entered: () => void; release: Promise<void> } | null,
  // userId → a gate the handshake's room read waits on (to revoke while a handshake is in flight).
  roomGates: new Map<string, { entered: () => void; release: Promise<void> }>(),
  // What app-logout's decode() answers, and old → new user ids (lib/legacy-ids.ts).
  decoded: null as Record<string, unknown> | null,
  legacy: new Map<string, string>(),
  // Fake pg clients of the realtime bridge, newest last.
  pgClients: [] as Array<import("events").EventEmitter>,
}))

vi.mock("next-auth/jwt", () => ({
  getToken: async ({ req }: { req: { cookies: Record<string, string> } }) => {
    const t = m.tokens.get(req.cookies["test-token"] ?? "")
    return t ? { ...t, name: t.id } : null
  },
  decode: async () => (m.decoded ? { ...m.decoded } : null),
}))

vi.mock("@/lib/legacy-ids", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/legacy-ids")>()),
  normalizeTokenUserId: async <T extends Record<string, unknown>>(token: T): Promise<T> => {
    const t = token as Record<string, unknown>
    for (const k of ["id", "sub"]) if (typeof t[k] === "string" && m.legacy.has(t[k] as string)) t[k] = m.legacy.get(t[k] as string)
    return token
  },
}))

vi.mock("pg", async () => {
  const { EventEmitter } = await import("events")
  class Client extends EventEmitter {
    constructor() { super(); m.pgClients.push(this) }
    async connect() {}
    async query() { return { rows: [] } }
    async end() {}
  }
  return { default: { Client }, Client }
})

vi.mock("@/lib/prisma", () => {
  // The user row's lock: `SELECT … FOR SHARE` in a session insert holds it until its transaction ends, and
  // the cutoff UPDATE of "sign out other sessions" waits for it (Postgres: FOR SHARE conflicts with the
  // UPDATE's row lock). One mutex per user here (two inserts also serialize, which Postgres would not do).
  const lockChain = new Map<string, Promise<void>>()
  const lockUser = async (userId: string): Promise<() => void> => {
    const prev = lockChain.get(userId) ?? Promise.resolve()
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    lockChain.set(userId, prev.then(() => held))
    await prev
    return release
  }
  const cutoffRead = async (userId: string): Promise<Date | null | undefined> => {
    if (m.failCutoffReads > 0) {
      m.failCutoffReads--
      throw new Error("connection terminated")
    }
    const cutoff = m.users.get(userId)?.sessionsCutoffAt
    const gate = m.cutoffGate
    if (gate) { m.cutoffGate = null; gate.entered(); await gate.release }
    return cutoff
  }
  type Where = { token?: string | { in?: string[]; not?: string }; userId?: string; revoked?: boolean; createdAt?: { lt?: Date } }
  const matches = (key: string, row: { userId: string; revoked: boolean; createdAt: Date }, w: Where) => {
    if (w.createdAt?.lt && !(row.createdAt.getTime() < w.createdAt.lt.getTime())) return false
    if (w.userId && row.userId !== w.userId) return false
    if (w.revoked !== undefined && row.revoked !== w.revoked) return false
    if (typeof w.token === "string" && key !== w.token) return false
    if (w.token && typeof w.token === "object") {
      if (w.token.in && !w.token.in.includes(key)) return false
      if (w.token.not && key === w.token.not) return false
    }
    return true
  }
  // An interactive transaction: rows it writes are seen by others only once it commits; an error rolls
  // them back.
  const $transaction = async <T,>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
    const staged: Array<{ token: string; userId: string; expiresAt: Date; createdAt?: Date }> = []
    const unlocks: Array<() => void> = []
    const tx = {
      $queryRaw: async (_sql: TemplateStringsArray, userId: string) => {
        unlocks.push(await lockUser(userId))
        const cutoff = await cutoffRead(userId)
        return m.users.has(userId) ? [{ sessionsCutoffAt: cutoff ?? null }] : []
      },
      userSession: {
        createMany: async ({ data }: { data: typeof staged }) => {
          staged.push(...data)
          return { count: data.length }
        },
      },
    }
    try {
      const out = await fn(tx)
      for (const d of staged) if (!m.rows.has(d.token)) m.rows.set(d.token, { userId: d.userId, revoked: false, lastActiveAt: new Date(), expiresAt: d.expiresAt, createdAt: d.createdAt ?? new Date() })
      return out
    } finally {
      for (const u of unlocks) u()
    }
  }
  const prisma = {
    $transaction,
    user: {
      findUnique: async ({ where, select }: { where: { id: string }; select?: Record<string, boolean> }) => {
        if (select && Object.keys(select).join() === "sessionsCutoffAt") {
          const cutoff = await cutoffRead(where.id)
          return m.users.has(where.id) ? { sessionsCutoffAt: cutoff } : null
        }
        const u = m.users.get(where.id)
        return u ? { email: `${where.id}@x.test`, sessionVersion: u.sessionVersion ?? 1, deactivatedAt: null, sessionsCutoffAt: u.sessionsCutoffAt, role: "USER", name: where.id, avatar: null } : null
      },
      findMany: async ({ where }: { where: { id: { in: string[] } } }) => {
        if (m.failSweep) throw new Error("connection terminated")
        return where.id.in.filter((id) => m.users.has(id)).map((id) => ({
          id, email: `${id}@x.test`, sessionVersion: m.users.get(id)!.sessionVersion ?? 1, deactivatedAt: null, sessionsCutoffAt: m.users.get(id)!.sessionsCutoffAt,
        }))
      },
      update: async ({ where, data }: { where: { id: string }; data: { sessionsCutoffAt?: Date } }) => {
        const unlock = await lockUser(where.id)
        const u = m.users.get(where.id)!
        if (data.sessionsCutoffAt) u.sessionsCutoffAt = data.sessionsCutoffAt
        unlock()
        return u
      },
    },
    userSession: {
      findUnique: async ({ where }: { where: { token: string } }) => {
        if (m.failRows.has(where.token)) throw new Error("connection terminated")
        const r = m.rows.get(where.token)
        const read = r ? { revoked: r.revoked, lastActiveAt: r.lastActiveAt, userId: r.userId } : null
        const gate = m.rowGates.get(where.token)
        if (gate) { m.rowGates.delete(where.token); gate.entered(); await gate.release }
        return read
      },
      findMany: async ({ where }: { where: Where }) => {
        const gate = where.revoked === false ? m.listGate : null
        if (gate) { m.listGate = null; gate.entered(); await gate.release }
        return [...m.rows].filter(([k, r]) => matches(k, r, where)).map(([token, r]) => ({ token, expiresAt: r.expiresAt, revoked: r.revoked, userId: r.userId }))
      },
      createMany: async ({ data }: { data: Array<{ token: string; userId: string; expiresAt: Date; createdAt?: Date }> }) => {
        for (const d of data) if (!m.rows.has(d.token)) m.rows.set(d.token, { userId: d.userId, revoked: false, lastActiveAt: new Date(), expiresAt: d.expiresAt, createdAt: d.createdAt ?? new Date() })
        return { count: data.length }
      },
      updateMany: async ({ where, data }: { where: Where; data: { revoked?: boolean } }) => {
        let count = 0
        for (const [k, r] of m.rows) if (matches(k, r, where)) { if (data.revoked) r.revoked = true; count++ }
        return { count }
      },
      deleteMany: async ({ where }: { where: Where }) => {
        if (m.failDeletes) throw new Error("connection terminated")
        let count = 0
        for (const [k, r] of [...m.rows]) if (matches(k, r, where)) { m.rows.delete(k); count++ }
        return { count }
      },
    },
    revokedSession: {
      findUnique: async ({ where }: { where: { sid: string } }) => (m.revoked.has(where.sid) ? { sid: where.sid } : null),
      findMany: async ({ where }: { where: { sid: { in: string[] } } }) => where.sid.in.filter((sid) => m.revoked.has(sid)).map((sid) => ({ sid })),
      createMany: async ({ data }: { data: Array<{ sid: string }> }) => {
        for (const d of data) m.revoked.add(d.sid)
        return { count: data.length }
      },
      deleteMany: async () => ({ count: 0 }),
    },
    workspaceMember: {
      findMany: async ({ where }: { where: { userId: string } }) => {
        const gate = m.roomGates.get(where.userId)
        if (gate) { gate.entered(); await gate.release }
        return []
      },
    },
  }
  return { default: prisma, prisma }
})

vi.mock("@/lib/chat-access", () => ({ conversationMemberAccess: async () => ({ ok: false }) }))
vi.mock("@/lib/rbac", () => ({ checkProjectAccess: async () => ({ allowed: false }) }))
vi.mock("@/lib/project-sheets", () => ({ resolveSheetAccess: async () => ({ allowed: false }) }))
vi.mock("@/lib/audit-query", () => ({ resolveAuditAccess: async () => ({ ok: false }) }))

import { NextRequest } from "next/server"
import { eventBus, BUS_EVENTS, setBusPublisher } from "@/lib/event-bus"
import { cutoffAfter, forgetSessionKeys, markSessionsEnded, newSessionStamp, recordUserSession, revokeOtherSessions, SessionNotIssuedError, revokeSessionKeys, sessionRejected, sessionStatus } from "@/lib/user-sessions"
import { getSessionCookieName } from "@/lib/session-cookie"
import { startRealtimeBridge } from "@/lib/realtime-bridge"
import { POST as appLogout } from "@/app/api/auth/app-logout/route"

let http: HTTPServer
let url = ""
const clients: ClientSocket[] = []
const nowSec = () => Math.floor(Date.now() / 1000)
let n = 0

/** A token for this user with a fresh sid (each test its own, so the per-process cache never carries over). */
function mint(userId: string, opts: { iat?: number; row?: boolean; sid?: string | null; version?: number; createdAt?: number } = {}): { name: string; sid: string | undefined } {
  const name = `t${++n}`
  const sid = opts.sid === null ? undefined : opts.sid ?? `sid-${n}`
  const iat = opts.iat ?? nowSec()
  m.tokens.set(name, { id: userId, sid, iat, exp: iat + 3600, sessionVersion: opts.version ?? 1 })
  // Recorded at sign-in, just after the token was issued (lib/user-sessions.ts recordUserSession).
  const createdAt = new Date(opts.createdAt ?? Math.max(Date.now(), iat * 1000))
  if (sid && opts.row !== false) m.rows.set(sid, { userId, revoked: false, lastActiveAt: new Date(), expiresAt: new Date(Date.now() + 3600_000), createdAt })
  return { name, sid }
}

function open(tokenName: string): ClientSocket {
  const socket = connect(url, {
    path: "/api/socket",
    transports: ["websocket"],
    extraHeaders: { cookie: `test-token=${tokenName}` },
    forceNew: true,
    reconnection: false,
  })
  clients.push(socket)
  return socket
}

/** Resolves "connected" or the refusal's message. */
function attempt(tokenName: string): Promise<{ socket: ClientSocket; result: string }> {
  const socket = open(tokenName)
  return new Promise((resolve) => {
    socket.on("connect", () => resolve({ socket, result: "connected" }))
    socket.on("connect_error", (err) => resolve({ socket, result: err.message }))
  })
}

async function connected(tokenName: string): Promise<ClientSocket> {
  const { socket, result } = await attempt(tokenName)
  expect(result).toBe("connected")
  return socket
}

function disconnectReason(socket: ClientSocket, ms = 500): Promise<string | null> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), ms)
    socket.once("disconnect", (reason) => { clearTimeout(t); resolve(reason) })
  })
}

beforeAll(async () => {
  http = createServer()
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve))
  url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`
  const { initializeSocketServer } = await import("../../pages/api/socket")
  const res = { socket: { server: http }, status: () => ({ end: () => {} }) }
  initializeSocketServer({} as never, res as never)
})

afterAll(async () => {
  for (const c of clients) c.disconnect()
  const io = (http as unknown as { io?: { close: () => void } }).io
  io?.close()
  await new Promise((r) => http.close(() => r(undefined)))
})

beforeEach(() => {
  m.users.clear()
  m.users.set("u-alice", { sessionsCutoffAt: null })
  m.users.set("u-bob", { sessionsCutoffAt: null })
})

describe("socket handshake: per-session revocation (same rule as the jwt callback)", () => {
  it("a live session connects", async () => {
    await connected(mint("u-alice").name)
  })

  it("a session that is new to the ledger connects and is recorded", async () => {
    const t = mint("u-alice", { row: false })
    await connected(t.name)
    expect(m.rows.get(t.sid!)?.revoked).toBe(false)
  })

  it("a session signed out on its own (RevokedSession) is refused", async () => {
    const t = mint("u-alice")
    m.revoked.add(t.sid!)
    expect((await attempt(t.name)).result).toBe("Invalid session")
  })

  it("a session whose ledger row is revoked is refused", async () => {
    const t = mint("u-alice")
    m.rows.get(t.sid!)!.revoked = true
    expect((await attempt(t.name)).result).toBe("Invalid session")
  })

  it("a token from before 'sign out other sessions' that never showed up since is refused", async () => {
    const t = mint("u-alice", { iat: nowSec() - 600, row: false })
    m.users.get("u-alice")!.sessionsCutoffAt = new Date(Date.now() - 60_000)
    expect((await attempt(t.name)).result).toBe("Invalid session")
    // A token minted after the cutoff still connects.
    await connected(mint("u-alice", { row: false }).name)
  })
})

describe("signing a session out closes its live sockets, and only its", () => {
  it("revoking one session (logout, Settings > Active sessions) closes that session's sockets", async () => {
    const a = mint("u-alice")
    const other = mint("u-alice")
    const bob = mint("u-bob")
    const [sa, sOther, sBob] = await Promise.all([connected(a.name), connected(other.name), connected(bob.name)])
    const [ra, rOther, rBob] = [disconnectReason(sa), disconnectReason(sOther), disconnectReason(sBob)]

    await revokeSessionKeys("u-alice", [a.sid!])

    expect(await ra).toBe("transport close")
    expect(await rOther).toBeNull()
    expect(await rBob).toBeNull()
    expect(sOther.connected && sBob.connected).toBe(true)
    // Its reconnect is refused at the handshake.
    expect((await attempt(a.name)).result).toBe("Invalid session")
  })

  it("a sign-out while the handshake is still in flight refuses it before it joins any room", async () => {
    const t = mint("u-bob")
    let entered!: () => void
    const inRooms = new Promise<void>((r) => { entered = r })
    let release!: () => void
    m.roomGates.set("u-bob", { entered, release: new Promise<void>((r) => { release = r }) })
    try {
      const pendingAttempt = attempt(t.name)
      await inRooms // past the session check, reading its rooms
      await revokeSessionKeys("u-bob", [t.sid!])
      release()
      expect((await pendingAttempt).result).toBe("Invalid session")
    } finally {
      m.roomGates.delete("u-bob")
    }
  })

  it("'sign out other sessions' keeps the caller's own socket", async () => {
    const keep = mint("u-alice")
    const gone = mint("u-alice")
    const noRow = mint("u-alice")
    const [sKeep, sGone, sNoRow] = await Promise.all([connected(keep.name), connected(gone.name), connected(noRow.name)])
    m.rows.delete(noRow.sid!) // its handshake could not record one
    // revokeOtherSessions waits for its whole-second cutoff (under a second).
    const [rKeep, rGone, rNoRow] = [disconnectReason(sKeep, 2_000), disconnectReason(sGone, 2_000), disconnectReason(sNoRow, 2_000)]

    await revokeOtherSessions("u-alice", keep.sid!)

    expect(await rGone).toBe("transport close")
    expect(await rNoRow).toBe("transport close")
    expect(await rKeep).toBeNull()
    expect((await attempt(gone.name)).result).toBe("Invalid session")
    // The row-less one was cached as live here: its reconnect must not ride that answer past the cutoff.
    expect((await attempt(noRow.name)).result).toBe("Invalid session")
  })

  it("a sessionVersion bump (markSessionsEnded) closes the sockets of older-version tokens only", async () => {
    const gone = mint("u-alice")
    const bob = mint("u-bob")
    const [sGone, sBob] = await Promise.all([connected(gone.name), connected(bob.name)])
    // The bump (a web password change): this browser's fresh cookie carries the new version.
    const bumpedAt = new Date()
    m.users.get("u-alice")!.sessionVersion = 2
    const keep = mint("u-alice", { version: 2 })
    const sKeep = await connected(keep.name)
    const [rKeep, rGone, rBob] = [disconnectReason(sKeep), disconnectReason(sGone), disconnectReason(sBob)]

    await markSessionsEnded("u-alice", bumpedAt, keep.sid)

    expect(await rGone).toBe("transport close")
    expect(await rKeep).toBeNull()
    expect(await rBob).toBeNull()
  })

  it("a revocation made by the other process (over the bridge) is not undone by this process's cache", async () => {
    const t = mint("u-alice")
    const s = await connected(t.name) // its "live" answer is now cached here
    const r = disconnectReason(s)
    // The other blue-green slot revoked it: database written there, event delivered here.
    m.rows.get(t.sid!)!.revoked = true
    m.revoked.add(t.sid!)
    eventBus.deliverRemote(BUS_EVENTS.SESSIONS_ENDED, { userId: "u-alice", sids: [t.sid] })

    expect(await r).toBe("transport close")
    expect((await attempt(t.name)).result).toBe("Invalid session")
  })
})

describe("unknown session state, cutoff races, legacy ids", () => {
  it("a handshake whose ledger cannot be read is refused with the retryable error, not 'Invalid session'", async () => {
    const t = mint("u-alice")
    m.failRows.add(t.sid!)
    try {
      expect((await attempt(t.name)).result).toBe("Authentication failed")
      // HTTP keeps its rule: a database error never signs anyone out.
      expect(await sessionRejected(m.tokens.get(t.name)!, "u-alice", null)).toBe(false)
    } finally {
      m.failRows.delete(t.sid!)
    }
    await connected(t.name)
  })

  it("a row created while 'sign out other sessions' runs is refused once the cutoff is visible", async () => {
    const t = mint("u-alice", { iat: nowSec() - 120, row: false })
    // The cutoff the caller read (none) is older than the database's.
    m.users.get("u-alice")!.sessionsCutoffAt = new Date(Date.now() - 1_000)
    expect(await sessionStatus(m.tokens.get(t.name)!, "u-alice", null)).toBe("rejected")
    // Checked before it was written: no row at all.
    expect(m.rows.has(t.sid!)).toBe(false)
  })

  it("app-logout of a legacy-id token without a sid ends the sockets the handshake knows under the new id", async () => {
    m.legacy.set("old-alice", "u-alice")
    const iat = nowSec()
    m.tokens.set("legacy-tok", { id: "old-alice", iat, exp: iat + 3600, sessionVersion: 1 })
    const s = await connected("legacy-tok")
    const r = disconnectReason(s)
    const heard: unknown[] = []
    const listen = (d: unknown) => heard.push(d)
    eventBus.on(BUS_EVENTS.SESSIONS_ENDED, listen)
    m.decoded = { id: "old-alice", iat }
    vi.stubEnv("AUTH_SECRET", "test-secret")
    try {
      const req = new NextRequest("http://localhost/api/auth/app-logout", {
        method: "POST",
        headers: { cookie: `${getSessionCookieName()}=x` },
      })
      expect((await appLogout(req)).status).toBe(200)
    } finally {
      eventBus.off(BUS_EVENTS.SESSIONS_ENDED, listen)
      m.decoded = null
      vi.unstubAllEnvs()
    }
    expect(heard).toEqual([{ userId: "u-alice", sids: [`legacy:u-alice:${iat}`] }])
    expect(await r).toBe("transport close")
    expect((await attempt("legacy-tok")).result).toBe("Invalid session")
  })
})

describe("the bridge to the other process drops and comes back", () => {
  it("a revocation sent while it was down is caught by re-checking every connected session", async () => {
    startRealtimeBridge()
    await vi.waitFor(() => expect(m.pgClients.length).toBe(1))
    await new Promise((r) => setTimeout(r, 20)) // LISTEN done, publisher installed

    const t = mint("u-alice")
    const keep = mint("u-bob")
    const [s, sKeep] = await Promise.all([connected(t.name), connected(keep.name)]) // both cached as live here
    const [r, rKeep] = [disconnectReason(s, 1_500), disconnectReason(sKeep, 1_500)]

    vi.useFakeTimers({ toFake: ["setTimeout"] })
    try {
      m.pgClients[0].emit("error", new Error("connection lost")) // the bridge drops; its retry is scheduled
      // Meanwhile the other process revoked the session; its SESSIONS_ENDED went nowhere.
      m.rows.get(t.sid!)!.revoked = true
      m.revoked.add(t.sid!)
      vi.advanceTimersByTime(15_000) // the retry runs: a new LISTEN connection
    } finally {
      vi.useRealTimers()
    }
    expect(m.pgClients.length).toBe(2)

    expect(await r).toBe("transport close")
    expect(await rKeep).toBeNull()
    expect((await attempt(t.name)).result).toBe("Invalid session")
    setBusPublisher(null)
  })
})

describe("a ledger read that overlaps a sign-out never caches 'live' over it", () => {
  function gate(key: string) {
    let entered!: () => void
    const inRead = new Promise<void>((r) => { entered = r })
    let release!: () => void
    m.rowGates.set(key, { entered, release: new Promise<void>((r) => { release = r }) })
    return { inRead, release }
  }

  it("revoked in this process while the read was in flight", async () => {
    const t = mint("u-alice")
    const tok = m.tokens.get(t.name)!
    const g = gate(t.sid!)
    const status = sessionStatus(tok, "u-alice", null)
    await g.inRead // it has read the row as live and waits
    await revokeSessionKeys("u-alice", [t.sid!])
    g.release()
    expect(await status).toBe("rejected")
    // The next connection meets the revocation, not a stale "live".
    expect(await sessionStatus(tok, "u-alice", null)).toBe("rejected")
    expect((await attempt(t.name)).result).toBe("Invalid session")
  })

  it("revoked by the other process (its SESSIONS_ENDED arrives) while the read was in flight", async () => {
    const t = mint("u-alice")
    const tok = m.tokens.get(t.name)!
    const g = gate(t.sid!)
    const status = sessionStatus(tok, "u-alice", null)
    await g.inRead
    // The other slot: database written there, the event invalidates here.
    m.rows.get(t.sid!)!.revoked = true
    m.revoked.add(t.sid!)
    forgetSessionKeys([t.sid!])
    g.release()
    expect(await status).toBe("rejected")
    expect((await attempt(t.name)).result).toBe("Invalid session")
  })
})

describe("every process re-checks its live sockets on a timer", () => {
  it(`a sign-out whose event never arrived closes the socket within the bound (${SWEEP_MS} ms × 1.2 here)`, async () => {
    const t = mint("u-alice")
    const keep = mint("u-bob")
    const [s, sKeep] = await Promise.all([connected(t.name), connected(keep.name)]) // cached as live here
    const [r, rKeep] = [disconnectReason(s, SWEEP_MS * 3), disconnectReason(sKeep, SWEEP_MS * 3)]
    // Revoked elsewhere; no SESSIONS_ENDED, no bridge reconnect.
    m.rows.get(t.sid!)!.revoked = true
    m.revoked.add(t.sid!)
    expect(await r).toBe("transport close")
    expect(await rKeep).toBeNull()
    expect((await attempt(t.name)).result).toBe("Invalid session")
  })

  it("a re-check that could not read the database is tried again soon, not left until a sign-out", async () => {
    const t = mint("u-alice")
    const s = await connected(t.name)
    m.failSweep = true
    try {
      m.rows.get(t.sid!)!.revoked = true
      m.revoked.add(t.sid!)
      await new Promise((r) => setTimeout(r, SWEEP_MS * 2))
      expect(s.connected).toBe(true) // nothing could be read: nothing decided
    } finally {
      m.failSweep = false
    }
    // Retried every SWEEP_RETRY_MS (~SWEEP_MS / 6) while failing: well before the next regular pass.
    expect(await disconnectReason(s, SWEEP_MS * 0.7)).toBe("transport close")
  })
})

describe("a sign-out names the sessions it ended: a login made after it is left alone", () => {
  it("'sign out other sessions' does not cancel the handshake of a login made meanwhile", async () => {
    const keep = mint("u-alice")
    const sKeep = await connected(keep.name)
    // A new device signs in just after the revocation's cutoff, its handshake still reading rooms.
    const fresh = mint("u-alice", { iat: nowSec() + 2 })
    let entered!: () => void
    const inRooms = new Promise<void>((r) => { entered = r })
    let release!: () => void
    m.roomGates.set("u-alice", { entered, release: new Promise<void>((r) => { release = r }) })
    try {
      const pendingAttempt = attempt(fresh.name)
      await inRooms
      m.roomGates.delete("u-alice")
      // Revokes the rows it read before this login's row (simulated: the new row is not among them).
      const row = m.rows.get(fresh.sid!)!
      m.rows.delete(fresh.sid!)
      await revokeOtherSessions("u-alice", keep.sid!)
      m.rows.set(fresh.sid!, row)
      release()
      expect((await pendingAttempt).result).toBe("connected")
    } finally {
      m.roomGates.delete("u-alice")
    }
    expect(sKeep.connected).toBe(true)
  })

  it("events heard from the other process close older sessions and spare newer ones", async () => {
    const old = mint("u-alice", { iat: nowSec() - 60, row: false })
    const newer = mint("u-alice", { iat: nowSec() + 2, row: false })
    const [sOld, sNewer] = await Promise.all([connected(old.name), connected(newer.name)])
    const [rOld, rNewer] = [disconnectReason(sOld), disconnectReason(sNewer)]
    // The other slot set the cutoff (and revoked the rows it found); its event names the cutoff.
    const cutoffMs = cutoffAfter(Date.now())
    m.users.get("u-alice")!.sessionsCutoffAt = new Date(cutoffMs)
    for (const k of [old.sid!, newer.sid!]) m.rows.delete(k) // as if their handshakes could not record them
    eventBus.deliverRemote(BUS_EVENTS.SESSIONS_ENDED, { userId: "u-alice", issuedBefore: cutoffMs, exceptSid: null })
    expect(await rOld).toBe("transport close")
    expect(await rNewer).toBeNull()

    m.users.get("u-alice")!.sessionVersion = 3
    const v2 = mint("u-alice", { version: 2 })
    const v3 = mint("u-alice", { version: 3 })
    m.users.get("u-alice")!.sessionVersion = 2
    const s2 = await connected(v2.name)
    m.users.get("u-alice")!.sessionVersion = 3
    const s3 = await connected(v3.name)
    const [r2, r3] = [disconnectReason(s2), disconnectReason(s3)]
    eventBus.deliverRemote(BUS_EVENTS.SESSIONS_ENDED, { userId: "u-alice", belowVersion: 3 })
    expect(await r2).toBe("transport close")
    expect(await r3).toBeNull()
  })
})

describe("only sessions issued before the cutoff or the bump are revoked, at the tokens' whole-second resolution", () => {
  it("the cutoff sits on a whole second, so 'issued before it' is exact for a seconds iat", () => {
    expect(cutoffAfter(Date.UTC(2026, 11, 9, 9, 0, 0, 1))).toBe(Date.UTC(2026, 11, 9, 9, 0, 1, 0))
    expect(cutoffAfter(Date.UTC(2026, 11, 9, 9, 0, 0, 999))).toBe(Date.UTC(2026, 11, 9, 9, 0, 1, 0))
    expect(cutoffAfter(Date.UTC(2026, 11, 9, 9, 0, 1, 0))).toBe(Date.UTC(2026, 11, 9, 9, 0, 2, 0))
  })

  it("'sign out other sessions': an older session is still refused; a login in the cutoff's own second survives (ledger, HTTP, socket)", async () => {
    const keep = mint("u-alice")
    const old = mint("u-alice", { iat: nowSec() - 30, createdAt: Date.now() - 30_000 })
    const [sKeep, sOld] = await Promise.all([connected(keep.name), connected(old.name)])
    const rOld = disconnectReason(sOld, 3_000)

    let entered!: () => void
    const listing = new Promise<void>((r) => { entered = r })
    let release!: () => void
    m.listGate = { entered, release: new Promise<void>((r) => { release = r }) }
    const revoking = revokeOtherSessions("u-alice", keep.sid!)
    await listing // the cutoff is stamped and reached; the rows are about to be read
    const cutoff = m.users.get("u-alice")!.sessionsCutoffAt!.getTime()
    // New devices sign in in the cutoff's own second (iat is whole seconds), after it: one recorded in the
    // ledger, one not (its first request will record it).
    const fresh = mint("u-alice", { iat: Math.floor(cutoff / 1000), createdAt: cutoff + 1 })
    const freshNoRow = mint("u-alice", { iat: Math.floor(cutoff / 1000), row: false })
    const [sFresh, sFreshNoRow] = await Promise.all([connected(fresh.name), connected(freshNoRow.name)])
    const [rFresh, rFreshNoRow] = [disconnectReason(sFresh, 1_000), disconnectReason(sFreshNoRow, 1_000)]
    release()
    await revoking

    // The attack still fails.
    expect(m.rows.get(old.sid!)!.revoked).toBe(true)
    expect(await rOld).toBe("transport close")
    expect((await attempt(old.name)).result).toBe("Invalid session")
    // The logins made after the cutoff are untouched: ledger, HTTP rule, sockets.
    expect(m.rows.get(fresh.sid!)!.revoked).toBe(false)
    expect(m.rows.get(freshNoRow.sid!)!.revoked).toBe(false)
    const cutoffAt = m.users.get("u-alice")!.sessionsCutoffAt
    expect(await sessionRejected(m.tokens.get(fresh.name)!, "u-alice", cutoffAt)).toBe(false)
    expect(await sessionRejected(m.tokens.get(freshNoRow.name)!, "u-alice", cutoffAt)).toBe(false)
    expect(await rFresh).toBeNull()
    expect(await rFreshNoRow).toBeNull()
    expect(sKeep.connected).toBe(true)
  })

  it("a row-less token of the cutoff's own second is let in, one of the second before is refused", async () => {
    const cutoffMs = cutoffAfter(Date.now()) - 1000 // a whole second already past
    m.users.get("u-alice")!.sessionsCutoffAt = new Date(cutoffMs)
    const before = mint("u-alice", { iat: cutoffMs / 1000 - 1, row: false })
    const at = mint("u-alice", { iat: cutoffMs / 1000, row: false })
    expect((await attempt(before.name)).result).toBe("Invalid session")
    await connected(at.name)
  })

  it("password reset (no keepKey): rows issued before the bump are ended, a login just after it in the same second keeps its row", async () => {
    const bumpedAt = new Date(Math.floor(Date.now() / 1000) * 1000 + 400) // mid-second
    const old = mint("u-alice", { iat: bumpedAt.getTime() / 1000 - 5, createdAt: bumpedAt.getTime() - 5_000 })
    const sameSecondBefore = mint("u-alice", { iat: Math.floor(bumpedAt.getTime() / 1000), createdAt: bumpedAt.getTime() - 100 })
    const sOld = await connected(old.name)
    const sSame = await connected(sameSecondBefore.name)
    const [rOld, rSame] = [disconnectReason(sOld), disconnectReason(sSame)]
    // The bump commits; then the person signs in again with the new password, still in that second.
    m.users.get("u-alice")!.sessionVersion = 2
    const fresh = mint("u-alice", { version: 2, iat: Math.floor(bumpedAt.getTime() / 1000), createdAt: bumpedAt.getTime() + 50 })
    const sFresh = await connected(fresh.name)
    const rFresh = disconnectReason(sFresh)

    await markSessionsEnded("u-alice", bumpedAt)

    expect(m.rows.get(old.sid!)!.revoked).toBe(true)
    expect(m.rows.get(fresh.sid!)!.revoked).toBe(false)
    expect(await sessionRejected(m.tokens.get(fresh.name)!, "u-alice", null)).toBe(false)
    expect(await rFresh).toBeNull()
    // Both old sessions are refused by the version check, the same-second one included.
    expect(await rOld).toBe("transport close")
    expect(await rSame).toBe("transport close")
    expect((await attempt(old.name)).result).toBe("Invalid session")
    expect((await attempt(sameSecondBefore.name)).result).toBe("Invalid session")
  })
})

describe("one issued-at value: the session check and the socket revocation always agree", () => {
  it("a token issued just before the cutoff with its row written just after it (and the reverse) gets one answer everywhere", async () => {
    const keep = mint("u-alice")
    const sKeep = await connected(keep.name)
    let entered!: () => void
    const listing = new Promise<void>((r) => { entered = r })
    let release!: () => void
    m.listGate = { entered, release: new Promise<void>((r) => { release = r }) }
    const revoking = revokeOtherSessions("u-alice", keep.sid!)
    await listing
    const cutoff = m.users.get("u-alice")!.sessionsCutoffAt!.getTime()
    // Tokens without `sit` (minted before it existed), whose iat and ledger row fall on opposite sides of
    // the cutoff: the encoder's clock reading vs the row's write time.
    const tokenBeforeRowAfter = mint("u-alice", { iat: cutoff / 1000 - 1, createdAt: cutoff + 200 })
    const tokenAfterRowBefore = mint("u-alice", { iat: cutoff / 1000, createdAt: cutoff - 200 })
    // A token minted now: `sit` and the row are one value.
    const stamped = mint("u-alice", { iat: cutoff / 1000 - 1, createdAt: (cutoff / 1000 - 1) * 1000 })
    m.tokens.get(stamped.name)!.sit = cutoff / 1000 - 1
    const cases = [tokenBeforeRowAfter, tokenAfterRowBefore, stamped]
    const socks = await Promise.all(cases.map((c) => connected(c.name)))
    const reasons = socks.map((s) => disconnectReason(s, 1_500))
    release()
    await revoking

    const cutoffAt = m.users.get("u-alice")!.sessionsCutoffAt
    for (const [i, c] of cases.entries()) {
      const httpRefuses = await sessionRejected(m.tokens.get(c.name)!, "u-alice", cutoffAt)
      const socketClosed = (await reasons[i]) === "transport close"
      expect({ case: i, socketClosed }).toEqual({ case: i, socketClosed: httpRefuses })
      expect({ case: i, reconnect: (await attempt(c.name)).result }).toEqual({ case: i, reconnect: httpRefuses ? "Invalid session" : "connected" })
    }
    // The row decides when there is one: written after the cutoff, kept; written before it, revoked.
    expect(await sessionRejected(m.tokens.get(tokenBeforeRowAfter.name)!, "u-alice", cutoffAt)).toBe(false)
    expect(await sessionRejected(m.tokens.get(tokenAfterRowBefore.name)!, "u-alice", cutoffAt)).toBe(true)
    expect(await sessionRejected(m.tokens.get(stamped.name)!, "u-alice", cutoffAt)).toBe(true)
    expect(sKeep.connected).toBe(true)
  })

  it("a row-less token is judged by its `sit` when it has one, not by the encoder's iat", async () => {
    const cutoffMs = cutoffAfter(Date.now()) - 1000
    m.users.get("u-alice")!.sessionsCutoffAt = new Date(cutoffMs)
    // Issued (sit) before the cutoff; re-encoded after it (iat later).
    const t = mint("u-alice", { iat: cutoffMs / 1000 + 5, row: false })
    m.tokens.get(t.name)!.sit = cutoffMs / 1000 - 1
    expect((await attempt(t.name)).result).toBe("Invalid session")
  })

  it("'sign out other sessions' landing between the stamp and the ledger write still ends that session (HTTP and socket)", async () => {
    const keep = mint("u-alice")
    // A login picks its sid and sit, then is held up (passkey checks, ...) before it records the row.
    const late = newSessionStamp()
    const lateTok = `t${++n}`
    m.tokens.set(lateTok, { id: "u-alice", sid: late.sid, sit: late.sit, iat: late.sit, exp: late.sit + 3600, sessionVersion: 1 })
    // Meanwhile the user signs out every other session: its row list cannot contain this one yet.
    await revokeOtherSessions("u-alice", keep.sid!)
    expect(m.rows.has(late.sid)).toBe(false)
    // The login is not issued (its route answers an error and hands out no token), and writes no row...
    await expect(recordUserSession({ userId: "u-alice", sid: late.sid, sit: late.sit })).rejects.toBeInstanceOf(SessionNotIssuedError)
    expect(m.rows.has(late.sid)).toBe(false)
    // A login whose stamp comes after the sign-out is left alone.
    const after = newSessionStamp()
    const afterTok = `t${++n}`
    m.tokens.set(afterTok, { id: "u-alice", sid: after.sid, sit: after.sit, iat: after.sit, exp: after.sit + 3600, sessionVersion: 1 })
    await recordUserSession({ userId: "u-alice", sid: after.sid, sit: after.sit })

    // ...and were its token out anyway, it would be refused everywhere.
    const cutoffAt = m.users.get("u-alice")!.sessionsCutoffAt
    expect(await sessionRejected(m.tokens.get(lateTok)!, "u-alice", cutoffAt)).toBe(true)
    expect((await attempt(lateTok)).result).toBe("Invalid session")
    expect(await sessionRejected(m.tokens.get(afterTok)!, "u-alice", cutoffAt)).toBe(false)
    expect((await attempt(afterTok)).result).toBe("connected")
  })

  it("a login whose cutoff re-read fails after its row was written is not issued, and its row is never trusted (HTTP and socket)", async () => {
    const keep = mint("u-alice")
    const late = newSessionStamp()
    const lateTok = `t${++n}`
    m.tokens.set(lateTok, { id: "u-alice", sid: late.sid, sit: late.sit, iat: late.sit, exp: late.sit + 3600, sessionVersion: 1 })
    await revokeOtherSessions("u-alice", keep.sid!)
    // The database blinks on the read that compares the session with the cutoff (and on any cleanup).
    m.failCutoffReads = 1
    m.failDeletes = true
    await expect(recordUserSession({ userId: "u-alice", sid: late.sid, sit: late.sit })).rejects.toBeInstanceOf(SessionNotIssuedError)
    m.failDeletes = false
    expect(m.failCutoffReads).toBe(0)
    expect(m.rows.get(late.sid)?.revoked ?? true).toBe(true)
    const cutoffAt = m.users.get("u-alice")!.sessionsCutoffAt
    expect(await sessionRejected(m.tokens.get(lateTok)!, "u-alice", cutoffAt)).toBe(true)
    expect((await attempt(lateTok)).result).toBe("Invalid session")
  })

  it("a lazily recorded row is never seen active before its cutoff check: a concurrent check of the same token is refused too", async () => {
    // The database's cutoff is newer than the token; both requests read the user before it (stale: none).
    const t = mint("u-alice", { iat: nowSec() - 120, row: false })
    m.users.get("u-alice")!.sessionsCutoffAt = new Date(cutoffAfter(Date.now()))
    let entered!: () => void
    const reading = new Promise<void>((r) => { entered = r })
    let release!: () => void
    m.cutoffGate = { entered, release: new Promise<void>((r) => { release = r }) }
    const first = sessionStatus(m.tokens.get(t.name)!, "u-alice", null)
    await reading
    // Mid-check, the cutoff not yet acted on: nothing in the ledger says this session is active.
    expect(m.rows.get(t.sid!)?.revoked ?? true).toBe(true)
    // Another request (another process: no shared cache) checks the same token now.
    forgetSessionKeys([t.sid!])
    const second = sessionStatus(m.tokens.get(t.name)!, "u-alice", null)
    release()
    expect(await first).toBe("rejected")
    expect(await second).toBe("rejected")
    expect(m.rows.get(t.sid!)?.revoked ?? true).toBe(true)
  })

  it("'sign out other sessions' landing between a lazy check's cutoff read and its insert still ends that token", async () => {
    const keep = mint("u-alice")
    const t = mint("u-alice", { row: false })
    let entered!: () => void
    const reading = new Promise<void>((r) => { entered = r })
    let release!: () => void
    m.cutoffGate = { entered, release: new Promise<void>((r) => { release = r }) }
    const lazy = sessionStatus(m.tokens.get(t.name)!, "u-alice", null)
    await reading // the cutoff (none yet) was read; the row is not written yet
    const revoking = revokeOtherSessions("u-alice", keep.sid!)
    release()
    await lazy
    await revoking
    const cutoffAt = m.users.get("u-alice")!.sessionsCutoffAt
    expect(await sessionStatus(m.tokens.get(t.name)!, "u-alice", cutoffAt)).toBe("rejected")
    expect((await attempt(t.name)).result).toBe("Invalid session")
    expect(await sessionStatus(m.tokens.get(keep.name)!, "u-alice", cutoffAt)).toBe("live")
  })

  it("a lazy check whose cutoff read fails leaves no row behind and answers unknown, even when cleanup would fail too", async () => {
    const t = mint("u-alice", { row: false })
    m.failCutoffReads = 1
    m.failDeletes = true
    expect(await sessionStatus(m.tokens.get(t.name)!, "u-alice", null)).toBe("unknown")
    m.failDeletes = false
    expect(m.rows.has(t.sid!)).toBe(false)
    // The next check (the database back) records and lets it in.
    expect(await sessionStatus(m.tokens.get(t.name)!, "u-alice", null)).toBe("live")
    expect(m.rows.get(t.sid!)?.revoked).toBe(false)
  })
})
