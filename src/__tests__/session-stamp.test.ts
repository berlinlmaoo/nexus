// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// A session's issue time is minted once (lib/user-sessions.ts newSessionStamp) and used twice: the token's
// `sit` claim and its ledger row's createdAt. The JWT's own `iat` is the encoder's clock reading, which can
// fall on the other side of a "sign out other sessions" cutoff from the row's write time; `sit` cannot.

const m = vi.hoisted(() => ({
  rows: [] as Array<{ token: string; createdAt: Date; revoked?: boolean }>,
  // The re-read of the cutoff after the ledger insert fails while set (the database blinking).
  failCutoffRead: false,
}))

vi.mock("@/lib/prisma", () => {
  const userSession = {
    createMany: async ({ data }: { data: Array<{ token: string; createdAt: Date }> }) => {
      m.rows.push(...data)
      return { count: data.length }
    },
  }
  const prisma = {
    // A transaction whose rows land only on commit (an error rolls them back).
    $transaction: async <T,>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
      const staged: Array<{ token: string; createdAt: Date }> = []
      const out = await fn({
        $queryRaw: async () => {
          if (m.failCutoffRead) throw new Error("connection terminated")
          return [{ sessionsCutoffAt: null }]
        },
        userSession: { createMany: async ({ data }: { data: typeof staged }) => { staged.push(...data); return { count: data.length } } },
      })
      m.rows.push(...staged)
      return out
    },
    user: {
      findUnique: async ({ select }: { select: Record<string, boolean> }) => {
        if (select.sessionsCutoffAt && m.failCutoffRead) throw new Error("connection terminated")
        return { sessionsCutoffAt: null, sessionVersion: 3 }
      },
    },
    userSession: {
      ...userSession,
      updateMany: async ({ where, data }: { where: { token: string }; data: { revoked: boolean } }) => {
        const hit = m.rows.filter((r) => r.token === where.token)
        for (const r of hit) r.revoked = data.revoked
        return { count: hit.length }
      },
    },
  }
  return { default: prisma, prisma }
})
vi.mock("@/lib/credentials-auth", () => ({
  checkCredentialUser: async () => ({ user: { id: "u-1", name: "A", email: "a@x.test", image: null } }),
}))
vi.mock("@/lib/audit", () => ({ logAudit: async () => undefined }))

import { NextRequest, NextResponse } from "next/server"
import { decode } from "next-auth/jwt"
import { reissueSessionCookie } from "@/lib/session-issue"
import { getSessionCookieName } from "@/lib/session-cookie"
import { issuedAtOf, newSessionStamp, recordUserSession, SessionNotIssuedError } from "@/lib/user-sessions"
import { POST as appLogin } from "@/app/api/auth/app-login/route"

beforeEach(() => {
  m.rows.length = 0
  m.failCutoffRead = false
  vi.stubEnv("AUTH_SECRET", "test-secret-test-secret-test-secret")
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

describe("one issued-at value per session", () => {
  it("newSessionStamp: whole seconds, and the row is written with exactly that time", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date("2026-12-09T09:00:00.999Z"))
    const stamp = newSessionStamp()
    expect(stamp.sit).toBe(Date.UTC(2026, 11, 9, 9, 0, 0) / 1000)
    // The row is written a moment later, in the next second: it still carries the stamp's time.
    vi.setSystemTime(new Date("2026-12-09T09:00:01.300Z"))
    await recordUserSession({ userId: "u-1", ...stamp })
    expect(m.rows).toHaveLength(1)
    expect(m.rows[0].createdAt.getTime()).toBe(stamp.sit * 1000)
  })

  it("a reissued session cookie carries `sit`, equal to its ledger row's createdAt", async () => {
    const res = NextResponse.json({ ok: true })
    const sid = await reissueSessionCookie(res, { id: "u-1", name: "A", email: "a@x.test", avatar: null }, 3)
    const raw = res.cookies.get(getSessionCookieName())!.value
    const token = (await decode({ token: raw, secret: "test-secret-test-secret-test-secret", salt: getSessionCookieName() })) as Record<string, unknown>
    expect(token.sid).toBe(sid)
    expect(typeof token.sit).toBe("number")
    expect(issuedAtOf(token)).toBe(token.sit)
    const row = m.rows.find((r) => r.token === sid)!
    expect(row.createdAt.getTime()).toBe((token.sit as number) * 1000)
  })

  it("issuedAtOf: `sit` first, the encoder's `iat` only for a token minted before `sit` existed", () => {
    expect(issuedAtOf({ sit: 100, iat: 105 })).toBe(100)
    expect(issuedAtOf({ iat: 105 })).toBe(105)
    expect(issuedAtOf({})).toBeNull()
  })
})

describe("a session whose row cannot be checked against the cutoff is not issued", () => {
  it("app login: the cutoff check fails -> 503, no token, no row left", async () => {
    m.failCutoffRead = true
    const res = await appLogin(new NextRequest("http://x.test/api/auth/app-login", {
      method: "POST",
      body: JSON.stringify({ email: "a@x.test", password: "pw" }),
    }))
    expect(res.status).toBe(503)
    const body = await res.json()
    expect(body).toMatchObject({ ok: false, error: "SessionUnavailable" })
    expect(body.token).toBeUndefined()
    expect(m.rows.filter((r) => !r.revoked)).toHaveLength(0)
  })

  it("reissued cookie: the same failure throws and sets no cookie", async () => {
    m.failCutoffRead = true
    const res = NextResponse.json({ ok: true })
    await expect(reissueSessionCookie(res, { id: "u-1", name: "A", email: "a@x.test", avatar: null }, 3)).rejects.toBeInstanceOf(SessionNotIssuedError)
    expect(res.cookies.get(getSessionCookieName())).toBeUndefined()
  })
})
