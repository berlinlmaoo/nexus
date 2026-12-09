// @vitest-environment node
import crypto from 'crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// A password reset or change must revoke the credentials a signed-in session can create without the
// password (MCP tokens, OAuth codes and tokens, passkeys), end the other sessions, and leave no window
// in which a credential checked before the change is written after it. Driven through the real routes
// against an in-memory Prisma; verifyMcpToken reads the same rows the MCP server would.

type TokenRow = { id: string; name: string; tokenHash: string; scopes: string[]; expiresAt: Date | null; clientId: string | null; refreshTokenHash: string | null; prevRefreshTokenHash?: string | null; refreshExpiresAt?: Date | null; userId: string }
type CodeRow = { id: string; codeHash: string; clientId: string; userId: string; redirectUri: string; codeChallenge: string; scopes: string[]; expiresAt: Date; consumedAt: Date | null }
type OtpRow = { id: string; email: string; purpose: string; codeHash: string; attempts: number; expiresAt: Date; consumedAt: Date | null }
type SessionRow = { token: string; userId: string; revoked: boolean; expiresAt: Date }
type Row = { id: string; userId: string; credentialId?: string; counter?: bigint }

const { db, hooks, prismaMock, authMock, current } = vi.hoisted(() => {
  const db = {
    apiTokens: [] as TokenRow[],
    passkeys: [] as Row[],
    passkeyChallenges: [] as Row[],
    oauthCodes: [] as CodeRow[],
    otps: [] as OtpRow[],
    sessions: [] as SessionRow[],
    revokedSessions: [] as { sid: string }[],
    user: { id: 'victim', name: 'Victim', email: 'victim@example.test', avatar: null as string | null, password: '', sessionVersion: 1, sessionsCutoffAt: null as Date | null, deactivatedAt: null as Date | null },
  }
  // Runs once at the start of the next $transaction: a password reset landing between a route's
  // authorization check and its write.
  const hooks = { beforeNextTx: null as null | (() => Promise<unknown>), afterNextTx: null as null | (() => Promise<unknown>) }
  const current = { userId: 'victim', session: null as null | Record<string, unknown> }
  let seq = 0
  const dropWhere = <T,>(rows: T[], drop: (r: T) => boolean) => {
    const before = rows.length
    const kept = rows.filter((r) => !drop(r))
    rows.length = 0
    rows.push(...kept)
    return { count: before - kept.length }
  }
  const userCopy = () => ({ ...db.user })
  const inList = (v: unknown, cond: unknown) => {
    if (cond === undefined) return true
    if (typeof cond === 'object' && cond !== null) {
      const c = cond as { in?: unknown[]; not?: unknown; gt?: Date; lt?: number }
      if (c.in) return c.in.includes(v)
      if ('not' in c) return v !== c.not
    }
    return v === cond
  }
  const prismaMock = {
    $transaction: async (cb: (tx: unknown) => unknown) => {
      if (hooks.beforeNextTx) {
        const h = hooks.beforeNextTx
        hooks.beforeNextTx = null
        await h()
      }
      const out = await cb(prismaMock)
      if (hooks.afterNextTx) {
        const h = hooks.afterNextTx
        hooks.afterNextTx = null
        await h()
      }
      return out
    },
    // SELECT … FROM "User" WHERE id = ? FOR UPDATE (lib/credential-state.ts)
    $queryRaw: async (_s: TemplateStringsArray, userId: string) => (userId === db.user.id ? [userCopy()] : []),
    user: {
      findUnique: async ({ where }: { where: { id: string } }) => (where.id === db.user.id ? userCopy() : null),
      findFirst: async () => userCopy(),
      updateMany: async ({ where, data }: { where: { id: string; password: string }; data: { password: string; sessionVersion?: { increment: number } } }) => {
        if (where.id !== db.user.id || where.password !== db.user.password) return { count: 0 }
        db.user.password = data.password
        if (data.sessionVersion) db.user.sessionVersion += data.sessionVersion.increment
        return { count: 1 }
      },
      update: async ({ where, data }: { where: { id: string }; data: { password?: string; sessionVersion?: { increment: number }; sessionsCutoffAt?: Date } }) => {
        if (where.id !== db.user.id) throw new Error('no such user')
        if (data.password) db.user.password = data.password
        if (data.sessionVersion) db.user.sessionVersion += data.sessionVersion.increment
        if (data.sessionsCutoffAt) db.user.sessionsCutoffAt = data.sessionsCutoffAt
        return userCopy()
      },
    },
    emailOtpVerification: {
      update: async () => {
        const o = db.otps[0]
        o.attempts += 1
        return { ...o }
      },
      updateMany: async ({ where, data }: { where: { id?: string; email?: string; purpose?: string; consumedAt: null; codeHash?: string; expiresAt?: { gt: Date }; attempts?: { lt: number } }; data: { consumedAt: Date } }) => {
        let count = 0
        for (const o of db.otps) {
          if (where.id && o.id !== where.id) continue
          if (where.email && o.email !== where.email) continue
          if (where.purpose && o.purpose !== where.purpose) continue
          if (o.consumedAt !== null) continue
          if (where.codeHash && o.codeHash !== where.codeHash) continue
          if (where.expiresAt && !(o.expiresAt > where.expiresAt.gt)) continue
          if (where.attempts && !(o.attempts < where.attempts.lt)) continue
          o.consumedAt = data.consumedAt
          count++
        }
        return { count }
      },
    },
    apiToken: {
      count: async ({ where }: { where: { userId: string } }) => db.apiTokens.filter((t) => t.userId === where.userId && !t.clientId).length,
      create: async ({ data }: { data: Omit<TokenRow, 'id'> }) => {
        const row: TokenRow = { ...data, id: `tok-${++seq}`, clientId: data.clientId ?? null, refreshTokenHash: data.refreshTokenHash ?? null }
        db.apiTokens.push(row)
        return { id: row.id, name: row.name, scopes: row.scopes, expiresAt: row.expiresAt, createdAt: new Date() }
      },
      findUnique: async ({ where }: { where: { tokenHash?: string; refreshTokenHash?: string; prevRefreshTokenHash?: string } }) => {
        const t = db.apiTokens.find((r) =>
          (where.tokenHash && r.tokenHash === where.tokenHash) ||
          (where.refreshTokenHash && r.refreshTokenHash === where.refreshTokenHash) ||
          (where.prevRefreshTokenHash && r.prevRefreshTokenHash === where.prevRefreshTokenHash))
        return t ? { ...t, user: { deactivatedAt: db.user.deactivatedAt }, client: t.clientId ? { clientName: 'OAuth app' } : null } : null
      },
      update: async () => ({}),
      updateMany: async ({ where, data }: { where: { id: string; refreshTokenHash: string }; data: Partial<TokenRow> }) => {
        const t = db.apiTokens.find((r) => r.id === where.id && r.refreshTokenHash === where.refreshTokenHash)
        if (!t) return { count: 0 }
        Object.assign(t, data)
        return { count: 1 }
      },
      delete: async ({ where }: { where: { id: string } }) => dropWhere(db.apiTokens, (r) => r.id === where.id),
      deleteMany: async ({ where }: { where: { userId: string } }) => dropWhere(db.apiTokens, (r) => r.userId === where.userId),
    },
    oAuthClient: { findUnique: async ({ where }: { where: { id: string } }) => (where.id === 'client-1' ? { id: 'client-1', clientName: 'OAuth app', redirectUris: ['https://client.example.test/cb'] } : null) },
    oAuthAuthCode: {
      findUnique: async ({ where }: { where: { codeHash: string } }) => {
        const c = db.oauthCodes.find((r) => r.codeHash === where.codeHash)
        return c ? { ...c, user: { deactivatedAt: db.user.deactivatedAt } } : null
      },
      updateMany: async ({ where, data }: { where: { id: string; consumedAt: null }; data: { consumedAt: Date } }) => {
        const c = db.oauthCodes.find((r) => r.id === where.id && r.consumedAt === null)
        if (!c) return { count: 0 }
        c.consumedAt = data.consumedAt
        return { count: 1 }
      },
      create: async ({ data }: { data: Omit<CodeRow, 'id' | 'consumedAt'> }) => {
        db.oauthCodes.push({ id: `code-${++seq}`, consumedAt: null, ...data })
        return {}
      },
      deleteMany: async ({ where }: { where: { userId?: string } }) => (where.userId ? dropWhere(db.oauthCodes, (r) => r.userId === where.userId) : { count: 0 }),
    },
    passkey: {
      findUnique: async ({ where }: { where: { credentialId: string } }) => {
        const p = db.passkeys.find((r) => r.credentialId === where.credentialId)
        return p ? { ...p, credentialId: p.credentialId, publicKey: Buffer.from([1]), counter: BigInt(0), transports: null, user: userCopy() } : null
      },
      updateMany: async ({ where }: { where: { id: string } }) => ({ count: db.passkeys.some((r) => r.id === where.id) ? 1 : 0 }),
      create: async ({ data }: { data: { userId: string; credentialId: string } }) => {
        db.passkeys.push({ id: `pk-${++seq}`, userId: data.userId, credentialId: data.credentialId })
        return {}
      },
      deleteMany: async ({ where }: { where: { userId: string } }) => dropWhere(db.passkeys, (r) => r.userId === where.userId),
    },
    passkeyChallenge: { deleteMany: async ({ where }: { where: { userId: string } }) => dropWhere(db.passkeyChallenges, (r) => r.userId === where.userId) },
    userSession: {
      findMany: async ({ where }: { where: { userId: string; revoked?: boolean; token?: unknown } }) =>
        db.sessions.filter((s) => s.userId === where.userId && (where.revoked === undefined || s.revoked === where.revoked) && inList(s.token, where.token)).map((s) => ({ ...s })),
      updateMany: async ({ where, data }: { where: { userId: string; token?: unknown; revoked?: boolean }; data: { revoked: boolean } }) => {
        let count = 0
        for (const s of db.sessions) {
          if (s.userId !== where.userId || !inList(s.token, where.token) || (where.revoked !== undefined && s.revoked !== where.revoked)) continue
          s.revoked = data.revoked
          count++
        }
        return { count }
      },
      findUnique: async ({ where }: { where: { token: string } }) => db.sessions.find((s) => s.token === where.token) ?? null,
      createMany: async ({ data }: { data: { userId: string; token: string; expiresAt: Date }[] }) => {
        for (const d of data) if (!db.sessions.some((r) => r.token === d.token)) db.sessions.push({ token: d.token, userId: d.userId, revoked: false, expiresAt: d.expiresAt })
        return { count: data.length }
      },
    },
    revokedSession: {
      createMany: async ({ data }: { data: { sid: string }[] }) => {
        for (const d of data) if (!db.revokedSessions.some((r) => r.sid === d.sid)) db.revokedSessions.push({ sid: d.sid })
        return { count: data.length }
      },
      findUnique: async ({ where }: { where: { sid: string } }) => db.revokedSessions.find((r) => r.sid === where.sid) ?? null,
      deleteMany: async () => ({ count: 0 }),
    },
    workspaceMember: {
      findUnique: async ({ where }: { where: { id?: string } }) =>
        where.id
          ? { role: 'MEMBER', workspaceId: 'ws-1', userId: db.user.id, user: { id: db.user.id, name: db.user.name, email: db.user.email } }
          : { role: 'BOD' },
      findMany: async () => [],
    },
  }
  const authMock = vi.fn(async () => ({ user: { id: current.userId } }) as unknown)
  return { db, hooks, prismaMock, authMock, current }
})

vi.mock('@/lib/prisma', () => ({ default: prismaMock, prisma: prismaMock }))
vi.mock('@/lib/auth', () => ({ auth: authMock }))
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(async () => {}) }))
vi.mock('@/lib/user-sessions', async (orig) => ({
  ...(await orig<typeof import('@/lib/user-sessions')>()),
  readSessionToken: vi.fn(async () => current.session),
}))
vi.mock('@/lib/session-issue', async (orig) => ({ ...(await orig<typeof import('@/lib/session-issue')>()), reissueSessionCookie: vi.fn(async () => 'kept-session') }))
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: () => ({ allowed: true, resetAt: 0 }),
  checkRateLimitByKey: () => ({ allowed: true, resetAt: 0 }),
  rateLimitResponse: () => new Response(null, { status: 429 }),
  trustedClientIp: () => '127.0.0.1',
}))
vi.mock('@/lib/auth-otp', () => ({
  OTP_MAX_VERIFY_ATTEMPTS: 5,
  canonicalOtpEmail: (e: string) => e.trim().toLowerCase(),
  getEmailOtp: async () => (db.otps[0] ? { ...db.otps[0] } : null),
  hashOtpCode: (_email: string, _purpose: string, code: string) => `hash-${code}`,
  isOtpExpired: (d: Date) => d.getTime() < Date.now(),
}))
vi.mock('@/lib/passkey', async (orig) => ({ ...(await orig<typeof import('@/lib/passkey')>()), takeChallenge: vi.fn(async () => ({ userId: 'victim' })) }))
vi.mock('@simplewebauthn/server', () => ({
  verifyRegistrationResponse: vi.fn(async () => ({ verified: true, registrationInfo: { credential: { id: 'cred-new', publicKey: new Uint8Array([1]), counter: 0, transports: [] } } })),
  verifyAuthenticationResponse: vi.fn(async () => ({ verified: true, authenticationInfo: { newCounter: 0 } })),
}))
vi.mock('@/lib/admin-access', () => ({ getAdminSessionContext: async () => ({ session: { user: { id: 'admin' } }, context: { user: { id: 'admin' }, canAccessUserManagement: true } }) }))
vi.mock('@/lib/feed', () => ({ getUserOrgRole: async (id: string) => (id === 'admin' ? 'BOD' : 'MEMBER'), isBodPlus: () => true }))
vi.mock('@/lib/google-directory', () => ({ directoryConfigured: () => false, getDirectoryAccount: async () => null }))
vi.mock('@/lib/notification-service', () => ({ createInAppNotification: vi.fn(async () => {}) }))
vi.mock('@/lib/org', async (orig) => ({ ...(await orig<typeof import('@/lib/org')>()), canWriteGlobalAccount: async () => true }))

import bcrypt from 'bcryptjs'
import { POST as mintToken } from '@/app/api/mcp/tokens/route'
import { POST as resetVerify } from '@/app/api/auth/password/reset/verify/route'
import { POST as changePassword } from '@/app/api/user/password/route'
import { PATCH as adminPatchUser } from '@/app/api/admin/users/[userId]/route'
import { POST as workspaceResetPassword } from '@/app/api/workspaces/members/[memberId]/password/route'
import { POST as registerVerify } from '@/app/api/auth/passkey/register/verify/route'
import { POST as loginVerify } from '@/app/api/auth/passkey/login/verify/route'
import { POST as oauthToken } from '@/app/api/mcp/oauth/token/route'
import { POST as oauthDecision } from '@/app/api/mcp/oauth/authorize/decision/route'
import { verifyMcpToken, hashToken } from '@/lib/mcp-token-auth'
import { sessionRejected } from '@/lib/user-sessions'

const req = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(`http://localhost${path}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } })
const verify = (token: string) => verifyMcpToken(new Request('http://localhost'), token)
const WEB = { 'x-nexus-client': 'web/1.0' }

/** Sign this request in as a session of the victim at the current sessionVersion. */
function signInAs(sid: string) {
  if (!db.sessions.some((s) => s.token === sid)) db.sessions.push({ token: sid, userId: 'victim', revoked: false, expiresAt: new Date(Date.now() + 86_400_000) })
  current.session = { sid, id: 'victim', sessionVersion: db.user.sessionVersion, iat: Math.floor(Date.now() / 1000) }
}

async function mint(): Promise<Response> {
  return mintToken(req('/api/mcp/tokens', { name: 'mcp' }))
}
async function mintOk(): Promise<string> {
  const res = await mint()
  expect(res.status).toBe(201)
  return (await res.json()).token
}

function seedOtp(code = '123456') {
  db.otps.length = 0
  db.otps.push({ id: 'otp-1', email: 'victim@example.test', purpose: 'PASSWORD_RESET', codeHash: `hash-${code}`, attempts: 0, expiresAt: new Date(Date.now() + 600_000), consumedAt: null })
}
async function resetByEmail(code = '123456', password = 'new-password-1') {
  return resetVerify(req('/api/auth/password/reset/verify', { email: 'victim@example.test', code, password }))
}
/** A complete password reset by email, as another actor would run it. */
async function resetNow() {
  seedOtp('999999')
  const res = await resetByEmail('999999', 'reset-password-9')
  expect(res.status).toBe(200)
}

async function seedAttackerCredentials() {
  const personal = await mintOk()
  db.apiTokens.push({ id: 'oauth-1', name: 'OAuth', tokenHash: 'oauth-hash', scopes: [], expiresAt: null, clientId: 'client-1', refreshTokenHash: 'refresh-hash', userId: 'victim' })
  db.oauthCodes.push({ id: 'code-0', codeHash: 'x', clientId: 'client-1', userId: 'victim', redirectUri: 'r', codeChallenge: 'c', scopes: [], expiresAt: new Date(Date.now() + 60_000), consumedAt: null })
  db.passkeys.push({ id: 'attacker-passkey', userId: 'victim', credentialId: 'cred-attacker' })
  db.passkeyChallenges.push({ id: 'challenge-1', userId: 'victim' })
  // Someone else's credentials must survive.
  db.apiTokens.push({ id: 'other-tok', name: 'other', tokenHash: 'other-hash', scopes: [], expiresAt: null, clientId: null, refreshTokenHash: null, userId: 'someone-else' })
  db.passkeys.push({ id: 'other-passkey', userId: 'someone-else', credentialId: 'cred-other' })
  expect(await verify(personal)).toBeDefined()
  return personal
}

function expectVictimCredentialsGone() {
  expect(db.apiTokens.map((t) => t.id)).toEqual(['other-tok'])
  expect(db.oauthCodes).toEqual([])
  expect(db.passkeys.map((p) => p.id)).toEqual(['other-passkey'])
  expect(db.passkeyChallenges).toEqual([])
}

beforeEach(async () => {
  process.env.AUTH_SECRET = 'test-secret-not-real'
  for (const rows of [db.apiTokens, db.passkeys, db.passkeyChallenges, db.oauthCodes, db.otps, db.sessions, db.revokedSessions] as unknown[][]) rows.length = 0
  db.user.password = await bcrypt.hash('old-password', 4)
  db.user.sessionVersion = 1
  db.user.sessionsCutoffAt = null
  hooks.beforeNextTx = null
  hooks.afterNextTx = null
  current.userId = 'victim'
  signInAs('sid-attacker')
})

describe('password reset by email (OTP verify)', () => {
  it('rejects an MCP token minted before the reset and removes the passkeys', async () => {
    const stolen = await seedAttackerCredentials()
    seedOtp()
    expect((await resetByEmail()).status).toBe(200)
    expect(await verify(stolen)).toBeUndefined()
    expectVictimCredentialsGone()
  })

  it('a token minted after the reset, from a new session, works', async () => {
    await seedAttackerCredentials()
    seedOtp()
    await resetByEmail()
    signInAs('sid-after-reset')
    expect((await verify(await mintOk()))?.extra).toMatchObject({ userId: 'victim' })
  })

  it('a wrong code revokes nothing', async () => {
    const token = await seedAttackerCredentials()
    seedOtp()
    expect((await resetByEmail('000000')).status).toBe(400)
    expect(await verify(token)).toBeDefined()
    expect(db.passkeys).toHaveLength(2)
  })

  it('a code is claimed exactly once, even by two requests at the same moment', async () => {
    seedOtp()
    const [a, b] = await Promise.all([resetByEmail('123456', 'first-password-1'), resetByEmail('123456', 'second-password-2')])
    expect([a.status, b.status].sort()).toEqual([200, 404])
    expect(db.user.sessionVersion).toBe(2)
  })

  it('a used code cannot be used again', async () => {
    seedOtp()
    expect((await resetByEmail('123456', 'first-password-1')).status).toBe(200)
    expect((await resetByEmail('123456', 'second-password-2')).status).toBe(404)
    expect(await bcrypt.compare('first-password-1', db.user.password)).toBe(true)
  })
})

describe('password change (self-service)', () => {
  it('from the web: rejects an earlier MCP token, removes passkeys, and re-issues this browser its cookie', async () => {
    const stolen = await seedAttackerCredentials()
    signInAs('sid-owner')
    const res = await changePassword(req('/api/user/password', { currentPassword: 'old-password', newPassword: 'new-password-1' }, WEB))
    expect(res.status).toBe(200)
    expect(await verify(stolen)).toBeUndefined()
    expectVictimCredentialsGone()
    expect(db.user.sessionVersion).toBe(2)
  })

  it('from the app: keeps the changing session, revokes every other one, revokes the credentials', async () => {
    const stolen = await seedAttackerCredentials() // minted from sid-attacker
    signInAs('sid-owner-phone')
    const res = await changePassword(req('/api/user/password', { currentPassword: 'old-password', newPassword: 'new-password-1' }))
    expect(res.status).toBe(200)
    expect(await verify(stolen)).toBeUndefined()
    expectVictimCredentialsGone()
    expect(db.user.sessionVersion).toBe(1) // the phone's token stays valid without a new one
    expect(db.sessions.find((s) => s.token === 'sid-attacker')?.revoked).toBe(true)
    expect(db.revokedSessions.map((r) => r.sid)).toContain('sid-attacker')
    expect(db.sessions.find((s) => s.token === 'sid-owner-phone')?.revoked).toBe(false)

    // The other session can no longer mint a replacement; the changing session still can.
    current.session = { sid: 'sid-attacker', id: 'victim', sessionVersion: 1, iat: Math.floor(Date.now() / 1000) - 60 }
    expect((await mint()).status).toBe(401)
    current.session = { sid: 'sid-owner-phone', id: 'victim', sessionVersion: 1, iat: Math.floor(Date.now() / 1000) - 60 }
    expect(await verify(await mintOk())).toBeDefined()
  })

  it('ends reset codes sent before the change', async () => {
    seedOtp()
    signInAs('sid-owner')
    await changePassword(req('/api/user/password', { currentPassword: 'old-password', newPassword: 'new-password-1' }, WEB))
    expect((await resetByEmail('123456', 'attacker-password')).status).toBe(404)
    expect(await bcrypt.compare('new-password-1', db.user.password)).toBe(true)
  })

  it('a wrong current password revokes nothing', async () => {
    const token = await seedAttackerCredentials()
    const res = await changePassword(req('/api/user/password', { currentPassword: 'wrong', newPassword: 'new-password-1' }))
    expect(res.status).toBe(400)
    expect(await verify(token)).toBeDefined()
    expect(db.passkeys).toHaveLength(2)
  })
})

describe('password set by an admin', () => {
  it('Control Room: revokes MCP tokens, OAuth codes, passkeys and outstanding reset codes', async () => {
    const stolen = await seedAttackerCredentials()
    seedOtp()
    current.userId = 'admin'
    const res = await adminPatchUser(new NextRequest('http://localhost/api/admin/users/victim', { method: 'PATCH', body: JSON.stringify({ password: 'admin-set-password' }), headers: { 'content-type': 'application/json' } }), { params: Promise.resolve({ userId: 'victim' }) })
    expect(res.status).toBe(200)
    expect(await verify(stolen)).toBeUndefined()
    expectVictimCredentialsGone()
    expect(db.otps[0].consumedAt).not.toBeNull()
  })

  it('workspace member reset: revokes MCP tokens, OAuth codes, passkeys and outstanding reset codes', async () => {
    const stolen = await seedAttackerCredentials()
    seedOtp()
    current.userId = 'admin'
    const res = await workspaceResetPassword(req('/api/workspaces/members/m-1/password', { password: 'admin-set-password' }), { params: Promise.resolve({ memberId: 'm-1' }) })
    expect(res.status).toBe(200)
    expect(await verify(stolen)).toBeUndefined()
    expectVictimCredentialsGone()
    expect(db.otps[0].consumedAt).not.toBeNull()
  })
})

describe('a credential checked before a reset is not written after it', () => {
  it('MCP token mint', async () => {
    hooks.beforeNextTx = resetNow
    expect((await mint()).status).toBe(401)
    expect(db.apiTokens).toEqual([])
  })

  it('passkey registration', async () => {
    hooks.beforeNextTx = resetNow
    const res = await registerVerify(req('/api/auth/passkey/register/verify', { credential: { id: 'cred-new' }, challenge: 'ch' }))
    expect(res.status).toBe(401)
    expect(db.passkeys).toEqual([])
  })

  it('passkey registration without a reset still works', async () => {
    const res = await registerVerify(req('/api/auth/passkey/register/verify', { credential: { id: 'cred-new' }, challenge: 'ch' }))
    expect(res.status).toBe(200)
    expect(db.passkeys.map((p) => p.credentialId)).toEqual(['cred-new'])
  })

  it('OAuth consent: no code is written', async () => {
    hooks.beforeNextTx = resetNow
    const res = await oauthDecision(req('/api/mcp/oauth/authorize/decision', { client_id: 'client-1', redirect_uri: 'https://client.example.test/cb', code_challenge: 'abc', approve: true }))
    expect(res.status).toBe(401)
    expect(db.oauthCodes).toEqual([])
  })

  it('passkey sign-in: no session is issued', async () => {
    db.passkeys.push({ id: 'pk-1', userId: 'victim', credentialId: 'cred-1' })
    hooks.beforeNextTx = resetNow
    const res = await loginVerify(req('/api/auth/passkey/login/verify', { credential: { id: 'cred-1' }, challenge: 'ch' }))
    expect(res.status).toBe(401)
    expect(db.sessions.map((r) => r.token)).toEqual(['sid-attacker'])
  })

  it('passkey sign-in without a reset issues a session at the current version', async () => {
    db.passkeys.push({ id: 'pk-1', userId: 'victim', credentialId: 'cred-1' })
    const res = await loginVerify(req('/api/auth/passkey/login/verify', { credential: { id: 'cred-1' }, challenge: 'ch' }))
    expect(res.status).toBe(200)
    expect(db.sessions).toHaveLength(2) // sid-attacker from beforeEach, and the new one
  })

  const verifier = 'v'.repeat(50)
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
  const seedCode = () => db.oauthCodes.push({ id: 'code-1', codeHash: hashToken('the-code'), clientId: 'client-1', userId: 'victim', redirectUri: 'https://client.example.test/cb', codeChallenge: challenge, scopes: [], expiresAt: new Date(Date.now() + 60_000), consumedAt: null })
  const exchange = () => oauthToken(req('/api/mcp/oauth/token', { grant_type: 'authorization_code', client_id: 'client-1', code: 'the-code', redirect_uri: 'https://client.example.test/cb', code_verifier: verifier }))

  it('OAuth code exchange', async () => {
    seedCode()
    hooks.beforeNextTx = resetNow
    expect((await exchange()).status).toBe(400)
    expect(db.apiTokens).toEqual([])
  })

  it('OAuth code exchange without a reset still works', async () => {
    seedCode()
    const res = await exchange()
    expect(res.status).toBe(200)
    expect(await verify((await res.json()).access_token)).toBeDefined()
  })

  it('OAuth refresh', async () => {
    db.apiTokens.push({ id: 'oauth-1', name: 'OAuth', tokenHash: 'a', scopes: [], expiresAt: null, clientId: 'client-1', refreshTokenHash: hashToken('the-refresh'), userId: 'victim' })
    hooks.beforeNextTx = resetNow
    const res = await oauthToken(req('/api/mcp/oauth/token', { grant_type: 'refresh_token', client_id: 'client-1', refresh_token: 'the-refresh' }))
    expect(res.status).toBe(400)
    expect(db.apiTokens).toEqual([])
  })
})

describe('password change: re-review', () => {
  const change = (headers: Record<string, string> = {}) =>
    changePassword(req('/api/user/password', { currentPassword: 'old-password', newPassword: 'new-password-1' }, headers))

  it('from the app, refuses when the calling session cannot be identified, and changes nothing', async () => {
    const token = await seedAttackerCredentials()
    current.session = null
    expect((await change()).status).toBe(400)
    expect(await bcrypt.compare('old-password', db.user.password)).toBe(true)
    expect(await verify(token)).toBeDefined()
    expect(db.sessions.find((s) => s.token === 'sid-attacker')?.revoked).toBe(false)
  })

  it('does not overwrite a reset that finished after the current password was checked', async () => {
    signInAs('sid-owner')
    hooks.beforeNextTx = resetNow
    expect((await change(WEB)).status).toBe(409)
    expect(await bcrypt.compare('reset-password-9', db.user.password)).toBe(true)
  })

  it('a passkey sign-in whose check finished just before an app password change does not escape it', async () => {
    db.passkeys.push({ id: 'pk-1', userId: 'victim', credentialId: 'cred-1' })
    // The password change runs right after the sign-in's transaction commits, before the route returns.
    hooks.afterNextTx = async () => {
      signInAs('sid-owner-phone')
      expect((await change()).status).toBe(200)
    }
    expect((await loginVerify(req('/api/auth/passkey/login/verify', { credential: { id: 'cred-1' }, challenge: 'ch' }))).status).toBe(200)
    const loginRows = db.sessions.filter((s) => !['sid-attacker', 'sid-owner-phone'].includes(s.token))
    expect(loginRows).toHaveLength(1)
    expect(loginRows[0].revoked).toBe(true)
    expect(db.sessions.find((s) => s.token === 'sid-owner-phone')?.revoked).toBe(false)
  })

  it('a passkey sign-in overlapping an app password change gets no session', async () => {
    db.passkeys.push({ id: 'pk-1', userId: 'victim', credentialId: 'cred-1' })
    signInAs('sid-owner-phone')
    hooks.beforeNextTx = async () => { expect((await change()).status).toBe(200) }
    current.session = { sid: 'sid-owner-phone', id: 'victim', sessionVersion: 1, iat: Math.floor(Date.now() / 1000) }
    const res = await loginVerify(req('/api/auth/passkey/login/verify', { credential: { id: 'cred-1' }, challenge: 'ch' }))
    expect(res.status).toBe(401)
    expect(db.sessions.map((s) => s.token).sort()).toEqual(['sid-attacker', 'sid-owner-phone'])
  })

  it('after an app password change, this process stops accepting the other sessions at once', async () => {
    // A sid no other test used: the session cache lives for the whole module.
    signInAs('sid-cache-other')
    const other = { ...current.session! }
    expect(await sessionRejected(other, 'victim', null)).toBe(false) // cached as live
    signInAs('sid-owner-phone')
    expect((await change()).status).toBe(200)
    // Hide the database answer: only the process cache can say "revoked" now.
    const rows = db.sessions.splice(0)
    const revoked = db.revokedSessions.splice(0)
    expect(await sessionRejected(other, 'victim', null)).toBe(true)
    db.sessions.push(...rows)
    db.revokedSessions.push(...revoked)
  })
})

describe('password change: sessions signed in after the commit', () => {
  const change = (headers: Record<string, string> = {}) =>
    changePassword(req('/api/user/password', { currentPassword: 'old-password', newPassword: 'new-password-1' }, headers))
  // A sign-in recorded right after the password change commits, before the route has finished.
  const signInRightAfterCommit = (sid: string, sessionVersion: () => number) => {
    hooks.afterNextTx = async () => {
      db.sessions.push({ token: sid, userId: 'victim', revoked: false, expiresAt: new Date(Date.now() + 86_400_000) })
      lateToken.sessionVersion = sessionVersion()
    }
    const lateToken: Record<string, unknown> = { sid, id: 'victim', iat: Math.floor(Date.now() / 1000) + 1 }
    return lateToken
  }

  it('from the app: a session created after the commit stays valid', async () => {
    signInAs('sid-owner-phone')
    const late = signInRightAfterCommit('sid-late-app', () => db.user.sessionVersion)
    expect((await change()).status).toBe(200)
    expect(db.sessions.find((s) => s.token === 'sid-attacker')?.revoked).toBe(true)
    expect(db.sessions.find((s) => s.token === 'sid-late-app')?.revoked).toBe(false)
    expect(db.revokedSessions.map((r) => r.sid)).not.toContain('sid-late-app')
    expect(await sessionRejected(late, 'victim', db.user.sessionsCutoffAt)).toBe(false)
  })

  it('from the web: a session created after the commit stays valid', async () => {
    signInAs('sid-owner')
    const late = signInRightAfterCommit('sid-late-web', () => db.user.sessionVersion)
    expect((await change(WEB)).status).toBe(200)
    expect(db.sessions.find((s) => s.token === 'sid-attacker')?.revoked).toBe(true)
    expect(db.sessions.find((s) => s.token === 'sid-late-web')?.revoked).toBe(false)
    expect(await sessionRejected(late, 'victim', db.user.sessionsCutoffAt)).toBe(false)
  })
})
