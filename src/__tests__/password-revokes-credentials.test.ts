import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// A password reset or change must revoke the credentials a signed-in session can create without the
// password: MCP tokens (personal and OAuth) and passkeys. Driven through the real routes against an
// in-memory Prisma, with verifyMcpToken reading the same rows the MCP server would.

type TokenRow = { id: string; name: string; tokenHash: string; scopes: string[]; expiresAt: Date | null; clientId: string | null; refreshTokenHash: string | null; userId: string }
type UserScoped = { id: string; userId: string }

const { db, prismaMock, authMock } = vi.hoisted(() => {
  const db = {
    apiTokens: [] as TokenRow[],
    passkeys: [] as UserScoped[],
    passkeyChallenges: [] as UserScoped[],
    oauthCodes: [] as UserScoped[],
    user: { id: 'victim', name: 'Victim', email: 'victim@example.test', avatar: null as string | null, password: '', sessionVersion: 1, deactivatedAt: null as Date | null },
  }
  let seq = 0
  const removeFor = (rows: UserScoped[] | TokenRow[], userId: string) => {
    const before = rows.length
    const kept = (rows as UserScoped[]).filter((r) => r.userId !== userId)
    rows.length = 0
    ;(rows as UserScoped[]).push(...kept)
    return { count: before - kept.length }
  }
  const prismaMock = {
    $transaction: async (cb: (tx: unknown) => unknown) => cb(prismaMock),
    user: {
      findUnique: async () => ({ password: db.user.password }),
      findFirst: async () => ({ id: db.user.id, name: db.user.name, email: db.user.email }),
      update: async ({ data }: { data: { password?: string; sessionVersion?: { increment: number } } }) => {
        if (data.password) db.user.password = data.password
        if (data.sessionVersion) db.user.sessionVersion += data.sessionVersion.increment
        return { id: db.user.id, name: db.user.name, email: db.user.email, avatar: db.user.avatar, sessionVersion: db.user.sessionVersion }
      },
    },
    emailOtpVerification: { update: async () => ({}) },
    apiToken: {
      count: async ({ where }: { where: { userId: string } }) => db.apiTokens.filter((t) => t.userId === where.userId && !t.clientId).length,
      create: async ({ data }: { data: Omit<TokenRow, 'id' | 'clientId' | 'refreshTokenHash'> }) => {
        const row: TokenRow = { id: `tok-${++seq}`, clientId: null, refreshTokenHash: null, ...data }
        db.apiTokens.push(row)
        return { id: row.id, name: row.name, scopes: row.scopes, expiresAt: row.expiresAt, createdAt: new Date() }
      },
      findUnique: async ({ where }: { where: { tokenHash: string } }) => {
        const t = db.apiTokens.find((r) => r.tokenHash === where.tokenHash)
        return t ? { ...t, user: { deactivatedAt: db.user.deactivatedAt }, client: t.clientId ? { clientName: 'OAuth app' } : null } : null
      },
      update: async () => ({}),
      deleteMany: async ({ where }: { where: { userId: string } }) => removeFor(db.apiTokens, where.userId),
    },
    oAuthAuthCode: { deleteMany: async ({ where }: { where: { userId: string } }) => removeFor(db.oauthCodes, where.userId) },
    passkey: { deleteMany: async ({ where }: { where: { userId: string } }) => removeFor(db.passkeys, where.userId) },
    passkeyChallenge: { deleteMany: async ({ where }: { where: { userId: string } }) => removeFor(db.passkeyChallenges, where.userId) },
  }
  const authMock = vi.fn(async () => ({ user: { id: 'victim' } }) as unknown)
  return { db, prismaMock, authMock }
})

vi.mock('@/lib/prisma', () => ({ default: prismaMock, prisma: prismaMock }))
vi.mock('@/lib/auth', () => ({ auth: authMock }))
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(async () => {}) }))
vi.mock('@/lib/user-sessions', () => ({ markSessionsEnded: vi.fn(async () => {}) }))
vi.mock('@/lib/session-issue', () => ({ reissueSessionCookie: vi.fn(async () => 'kept-session') }))
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: () => ({ allowed: true, resetAt: 0 }),
  checkRateLimitByKey: () => ({ allowed: true, resetAt: 0 }),
  rateLimitResponse: () => new Response(null, { status: 429 }),
}))
vi.mock('@/lib/auth-otp', () => ({
  OTP_MAX_VERIFY_ATTEMPTS: 5,
  getEmailOtp: async () => ({ consumedAt: null, expiresAt: new Date(Date.now() + 600_000), attempts: 0, codeHash: 'good-hash' }),
  hashOtpCode: (_email: string, _purpose: string, code: string) => (code === '123456' ? 'good-hash' : 'bad-hash'),
  isOtpExpired: () => false,
}))

import bcrypt from 'bcryptjs'
import { POST as mintToken } from '@/app/api/mcp/tokens/route'
import { POST as resetVerify } from '@/app/api/auth/password/reset/verify/route'
import { POST as changePassword } from '@/app/api/user/password/route'
import { verifyMcpToken } from '@/lib/mcp-token-auth'
import { reissueSessionCookie } from '@/lib/session-issue'

const req = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(`http://localhost${path}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } })

async function mint(): Promise<string> {
  const res = await mintToken(req('/api/mcp/tokens', { name: 'mcp' }))
  expect(res.status).toBe(201)
  return (await res.json()).token
}

async function seedAttackerCredentials() {
  const personal = await mint()
  // An OAuth connection (access + refresh) and a pending OAuth code, as the OAuth flow leaves them.
  db.apiTokens.push({ id: 'oauth-1', name: 'OAuth', tokenHash: 'oauth-hash', scopes: [], expiresAt: null, clientId: 'client-1', refreshTokenHash: 'refresh-hash', userId: 'victim' })
  db.oauthCodes.push({ id: 'code-1', userId: 'victim' })
  db.passkeys.push({ id: 'attacker-passkey', userId: 'victim' })
  db.passkeyChallenges.push({ id: 'challenge-1', userId: 'victim' })
  // Someone else's credentials must survive.
  db.apiTokens.push({ id: 'other-tok', name: 'other', tokenHash: 'other-hash', scopes: [], expiresAt: null, clientId: null, refreshTokenHash: null, userId: 'someone-else' })
  db.passkeys.push({ id: 'other-passkey', userId: 'someone-else' })
  expect(await verifyMcpToken(new Request('http://localhost'), personal)).toBeDefined()
  return personal
}

function expectVictimCredentialsGone() {
  expect(db.apiTokens.filter((t) => t.userId === 'victim')).toEqual([])
  expect(db.oauthCodes).toEqual([])
  expect(db.passkeys.map((p) => p.id)).toEqual(['other-passkey'])
  expect(db.passkeyChallenges).toEqual([])
  expect(db.apiTokens.map((t) => t.id)).toEqual(['other-tok'])
}

beforeEach(async () => {
  db.apiTokens.length = 0
  db.passkeys.length = 0
  db.passkeyChallenges.length = 0
  db.oauthCodes.length = 0
  db.user.password = await bcrypt.hash('old-password', 4)
  db.user.sessionVersion = 1
  vi.mocked(reissueSessionCookie).mockClear()
})

describe('password reset (OTP verify) revokes MCP tokens and passkeys', () => {
  it('rejects an MCP token minted before the reset and removes the passkeys', async () => {
    const stolen = await seedAttackerCredentials()

    const res = await resetVerify(req('/api/auth/password/reset/verify', { email: 'victim@example.test', code: '123456', password: 'new-password-1' }))
    expect(res.status).toBe(200)

    expect(await verifyMcpToken(new Request('http://localhost'), stolen)).toBeUndefined()
    expectVictimCredentialsGone()
  })

  it('a token minted after the reset works', async () => {
    await seedAttackerCredentials()
    await resetVerify(req('/api/auth/password/reset/verify', { email: 'victim@example.test', code: '123456', password: 'new-password-1' }))

    const fresh = await mint()
    const info = await verifyMcpToken(new Request('http://localhost'), fresh)
    expect(info?.extra).toMatchObject({ userId: 'victim' })
  })

  it('a wrong code revokes nothing', async () => {
    const token = await seedAttackerCredentials()
    // A failed verify increments attempts on the OTP row; the mock returns the updated row.
    prismaMock.emailOtpVerification.update = async () => ({ attempts: 1 })
    const res = await resetVerify(req('/api/auth/password/reset/verify', { email: 'victim@example.test', code: '000000', password: 'new-password-1' }))
    prismaMock.emailOtpVerification.update = async () => ({})
    expect(res.status).toBe(400)
    expect(await verifyMcpToken(new Request('http://localhost'), token)).toBeDefined()
    expect(db.passkeys).toHaveLength(2)
  })
})

describe('password change revokes MCP tokens and passkeys', () => {
  it('from the web: rejects an earlier MCP token, removes passkeys, and keeps the session that changed it', async () => {
    const stolen = await seedAttackerCredentials()

    const res = await changePassword(req('/api/user/password', { currentPassword: 'old-password', newPassword: 'new-password-1' }, { 'x-nexus-client': 'web/1.0' }))
    expect(res.status).toBe(200)

    expect(await verifyMcpToken(new Request('http://localhost'), stolen)).toBeUndefined()
    expectVictimCredentialsGone()
    // The browser that made the change gets a fresh cookie, as before.
    expect(reissueSessionCookie).toHaveBeenCalledTimes(1)
  })

  it('from the app: revokes the same credentials without bumping the session version', async () => {
    const stolen = await seedAttackerCredentials()

    const res = await changePassword(req('/api/user/password', { currentPassword: 'old-password', newPassword: 'new-password-1' }))
    expect(res.status).toBe(200)

    expect(await verifyMcpToken(new Request('http://localhost'), stolen)).toBeUndefined()
    expectVictimCredentialsGone()
    expect(db.user.sessionVersion).toBe(1)
  })

  it('a token minted after the change works', async () => {
    await seedAttackerCredentials()
    await changePassword(req('/api/user/password', { currentPassword: 'old-password', newPassword: 'new-password-1' }, { 'x-nexus-client': 'web/1.0' }))

    const fresh = await mint()
    expect(await verifyMcpToken(new Request('http://localhost'), fresh)).toBeDefined()
  })

  it('a wrong current password revokes nothing', async () => {
    const token = await seedAttackerCredentials()
    const res = await changePassword(req('/api/user/password', { currentPassword: 'wrong', newPassword: 'new-password-1' }))
    expect(res.status).toBe(400)
    expect(await verifyMcpToken(new Request('http://localhost'), token)).toBeDefined()
    expect(db.passkeys).toHaveLength(2)
  })
})
