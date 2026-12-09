// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { createServer, type Server as HTTPServer } from "http"
import type { AddressInfo } from "net"
import { io as connect, type Socket as ClientSocket } from "socket.io-client"

// Session revocation on the realtime socket, end to end on a real Socket.IO server (pages/api/socket.ts)
// with real socket.io-client connections; only the database and the session cookie are faked. What it
// proves: the handshake applies the same per-session rule as the jwt callback (lib/auth.ts →
// sessionRejected): a session signed out on its own, or one older than "sign out other sessions" that
// never showed up since, is refused; a live one connects. And signing a session out closes the sockets
// of that session only (logout, Settings > Active sessions, a sessionVersion bump, the other process).

type Tok = { id: string; sid?: string; iat: number; exp: number; sessionVersion: number }

const m = vi.hoisted(() => ({
  users: new Map<string, { sessionsCutoffAt: Date | null }>(),
  // The cookie value names a token here; a real JWT is not the point.
  tokens: new Map<string, Tok>(),
  // UserSession rows by key (`token` column) and RevokedSession keys.
  rows: new Map<string, { userId: string; revoked: boolean; lastActiveAt: Date; expiresAt: Date }>(),
  revoked: new Set<string>(),
}))

vi.mock("next-auth/jwt", () => ({
  getToken: async ({ req }: { req: { cookies: Record<string, string> } }) => {
    const t = m.tokens.get(req.cookies["test-token"] ?? "")
    return t ? { ...t, name: t.id } : null
  },
  decode: async () => null,
}))

vi.mock("@/lib/prisma", () => {
  type Where = { token?: string | { in?: string[]; not?: string }; userId?: string; revoked?: boolean }
  const matches = (key: string, row: { userId: string; revoked: boolean }, w: Where) => {
    if (w.userId && row.userId !== w.userId) return false
    if (w.revoked !== undefined && row.revoked !== w.revoked) return false
    if (typeof w.token === "string" && key !== w.token) return false
    if (w.token && typeof w.token === "object") {
      if (w.token.in && !w.token.in.includes(key)) return false
      if (w.token.not && key === w.token.not) return false
    }
    return true
  }
  const prisma = {
    user: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        const u = m.users.get(where.id)
        return u ? { email: `${where.id}@x.test`, sessionVersion: 1, deactivatedAt: null, sessionsCutoffAt: u.sessionsCutoffAt, role: "USER", name: where.id, avatar: null } : null
      },
      update: async ({ where, data }: { where: { id: string }; data: { sessionsCutoffAt?: Date } }) => {
        const u = m.users.get(where.id)!
        if (data.sessionsCutoffAt) u.sessionsCutoffAt = data.sessionsCutoffAt
        return u
      },
    },
    userSession: {
      findUnique: async ({ where }: { where: { token: string } }) => {
        const r = m.rows.get(where.token)
        return r ? { revoked: r.revoked, lastActiveAt: r.lastActiveAt, userId: r.userId } : null
      },
      findMany: async ({ where }: { where: Where }) =>
        [...m.rows].filter(([k, r]) => matches(k, r, where)).map(([token, r]) => ({ token, expiresAt: r.expiresAt })),
      createMany: async ({ data }: { data: Array<{ token: string; userId: string; expiresAt: Date }> }) => {
        for (const d of data) if (!m.rows.has(d.token)) m.rows.set(d.token, { userId: d.userId, revoked: false, lastActiveAt: new Date(), expiresAt: d.expiresAt })
        return { count: data.length }
      },
      updateMany: async ({ where, data }: { where: Where; data: { revoked?: boolean } }) => {
        let count = 0
        for (const [k, r] of m.rows) if (matches(k, r, where)) { if (data.revoked) r.revoked = true; count++ }
        return { count }
      },
    },
    revokedSession: {
      findUnique: async ({ where }: { where: { sid: string } }) => (m.revoked.has(where.sid) ? { sid: where.sid } : null),
      createMany: async ({ data }: { data: Array<{ sid: string }> }) => {
        for (const d of data) m.revoked.add(d.sid)
        return { count: data.length }
      },
      deleteMany: async () => ({ count: 0 }),
    },
    workspaceMember: { findMany: async () => [] },
  }
  return { default: prisma, prisma }
})

vi.mock("@/lib/chat-access", () => ({ conversationMemberAccess: async () => ({ ok: false }) }))
vi.mock("@/lib/rbac", () => ({ checkProjectAccess: async () => ({ allowed: false }) }))
vi.mock("@/lib/project-sheets", () => ({ resolveSheetAccess: async () => ({ allowed: false }) }))
vi.mock("@/lib/audit-query", () => ({ resolveAuditAccess: async () => ({ ok: false }) }))

import { eventBus, BUS_EVENTS } from "@/lib/event-bus"
import { markSessionsEnded, revokeOtherSessions, revokeSessionKeys } from "@/lib/user-sessions"

let http: HTTPServer
let url = ""
const clients: ClientSocket[] = []
const nowSec = () => Math.floor(Date.now() / 1000)
let n = 0

/** A token for this user with a fresh sid (each test its own, so the per-process cache never carries over). */
function mint(userId: string, opts: { iat?: number; row?: boolean; sid?: string | null } = {}): { name: string; sid: string | undefined } {
  const name = `t${++n}`
  const sid = opts.sid === null ? undefined : opts.sid ?? `sid-${n}`
  const iat = opts.iat ?? nowSec()
  m.tokens.set(name, { id: userId, sid, iat, exp: iat + 3600, sessionVersion: 1 })
  if (sid && opts.row !== false) m.rows.set(sid, { userId, revoked: false, lastActiveAt: new Date(), expiresAt: new Date(Date.now() + 3600_000) })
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

  it("'sign out other sessions' keeps the caller's own socket", async () => {
    const keep = mint("u-alice")
    const gone = mint("u-alice")
    const noRow = mint("u-alice")
    const [sKeep, sGone, sNoRow] = await Promise.all([connected(keep.name), connected(gone.name), connected(noRow.name)])
    m.rows.delete(noRow.sid!) // its handshake could not record one
    const [rKeep, rGone, rNoRow] = [disconnectReason(sKeep), disconnectReason(sGone), disconnectReason(sNoRow)]

    await revokeOtherSessions("u-alice", keep.sid!)

    expect(await rGone).toBe("transport close")
    expect(await rNoRow).toBe("transport close")
    expect(await rKeep).toBeNull()
    expect((await attempt(gone.name)).result).toBe("Invalid session")
  })

  it("a sessionVersion bump (markSessionsEnded) closes every socket of the user but the kept session", async () => {
    const keep = mint("u-alice")
    const gone = mint("u-alice")
    const bob = mint("u-bob")
    const [sKeep, sGone, sBob] = await Promise.all([connected(keep.name), connected(gone.name), connected(bob.name)])
    const [rKeep, rGone, rBob] = [disconnectReason(sKeep), disconnectReason(sGone), disconnectReason(sBob)]

    await markSessionsEnded("u-alice", keep.sid)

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
