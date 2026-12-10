import { decode } from "next-auth/jwt"
import prisma from "@/lib/prisma"
import { getSessionCookieName } from "@/lib/session-cookie"
import { createLogger } from "@/lib/logger"
import { clientIpFromHeaders } from "@/lib/client-ip"
import { normalizeTokenUserId } from '@/lib/legacy-ids'
import { eventBus, BUS_EVENTS } from "@/lib/event-bus"

/**
 * The session list behind Settings → Security → Active sessions (12 Oct 2026).
 *
 * Sessions stay stateless JWTs; this table is the ledger beside them. Every sign-in route (web
 * password, passkey, app-login, direct-login, SSO) records one UserSession row whose `token` column
 * holds the JWT's `sid` claim — never the JWT itself. The jwt callback (lib/auth.ts) then asks
 * `sessionRejected()` on each request: a revoked row ends that one token, and a live row gets its
 * lastActiveAt bumped at most every 5 minutes.
 *
 * Tokens minted before this table was written to (every device signed in today) have no row: the
 * first request after deploy creates one lazily, so they appear in the list without signing anyone
 * out. A token with no `sid` at all (minted 24–29 Sep 2026, before sids) is keyed by
 * `legacy:<userId>:<iat>` — its iat never changes (nothing re-encodes these cookies) — and can be
 * revoked like any other.
 *
 * "Sign out other sessions" revokes every row except the caller's and stamps User.sessionsCutoffAt,
 * so a token that has not made a request since (no row yet) is refused when it first shows up rather
 * than lazily listed as live.
 *
 * Lookups are cached per process (30 s for "live", for good once revoked); revocations made in this
 * process take effect at once, those made by the other blue-green slot within 30 s.
 */

const log = createLogger("user-sessions")

const RECHECK_MS = 30_000
const TOUCH_EVERY_MS = 5 * 60_000
const CACHE_MAX = 20_000
const FALLBACK_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000

type HeaderSource = { get(name: string): string | null } | null | undefined

type Entry = { revoked: boolean; checkedAt: number; touchedAt: number; userId: string }
const cache = new Map<string, Entry>()

/**
 * Bumped by every invalidation (a revocation here, or one heard from the other process). A database read
 * that overlapped one may have seen the session before it was signed out, so its "live" answer is not
 * cached (sessionStatus reads again). Invalidations are rare, so a read is almost never repeated.
 */
let invalidations = 0

function remember(key: string, entry: Entry) {
  // A revocation is final: no answer read before it may replace it.
  if (!entry.revoked && cache.get(key)?.revoked) return
  if (cache.size >= CACHE_MAX) cache.clear()
  cache.set(key, entry)
}

/** Where the request came from: the client IP by the proxy trust rule of lib/client-ip.ts (as rate limiting uses). */
export function requestOrigin(h: HeaderSource): { ipAddress: string | null; userAgent: string | null; client: string | null } {
  if (!h) return { ipAddress: null, userAgent: null, client: null }
  const ip = clientIpFromHeaders(h)
  return {
    ipAddress: ip ? ip.slice(0, 64) : null,
    userAgent: h.get("user-agent")?.slice(0, 512) || null,
    client: h.get("x-nexus-client")?.trim().slice(0, 64) || null,
  }
}

type TokenLike = Record<string, unknown>

/** The key a token is listed and revoked under: its `sid`, or `legacy:<userId>:<iat>` for a token minted before sids. */
export function sessionKeyOf(token: TokenLike | null | undefined): string | null {
  if (!token) return null
  if (typeof token.sid === "string" && token.sid) return token.sid
  const userId = typeof token.id === "string" ? token.id : typeof token.sub === "string" ? token.sub : null
  if (userId && typeof token.iat === "number") return `legacy:${userId}:${token.iat}`
  return null
}

/**
 * A new session's id and issue time, minted once: the token carries both (`sid`, `sit`) and the ledger row
 * is written with them (recordUserSession). `sit` is whole seconds. The token's own `iat` cannot serve: the
 * JWT encoder stamps it with its own clock reading (and again whenever the cookie is re-encoded), so it
 * may fall on the other side of a cutoff from the row's write time.
 */
export function newSessionStamp(): { sid: string; sit: number } {
  return { sid: crypto.randomUUID(), sit: Math.floor(Date.now() / 1000) }
}

/**
 * When this token's session was issued, in whole seconds: `sit`, or `iat` for a token minted before `sit`
 * existed. The one value every cutoff is compared with (sessionStatus, signedOutSessionKeys, the ledger
 * rows, whose createdAt is this value), so every path decides "issued before the cutoff" alike.
 */
export function issuedAtOf(token: TokenLike | null | undefined): number | null {
  if (!token) return null
  if (typeof token.sit === "number") return token.sit
  if (typeof token.iat === "number") return token.iat
  return null
}

/**
 * Thrown by recordUserSession when the session must not be issued: its row could not be written and
 * checked against the cutoff, or "sign out other sessions" landed before it was written. The caller hands
 * out no token or cookie (lib/session-issue.ts sessionNotIssuedResponse).
 */
export class SessionNotIssuedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "SessionNotIssuedError"
  }
}

/**
 * Record a session at sign-in, before its token is handed out. Throws SessionNotIssuedError when the
 * session is not good to issue; the sign-in then fails and no token goes out.
 *
 * "Sign out other sessions" may land between the moment this session's `sit` was chosen and this write
 * (the login route still had work to do): its row list was read before this row existed, so this row
 * would escape it, and every check trusts an active row. So the cutoff is read again after the insert,
 * and a session issued before it is not issued. revokeOtherSessions stamps the cutoff before it lists the
 * rows, so one of the two always sees the other: either its list found this row, or this read finds its
 * cutoff. If the insert or that read fails, the row may be stored as active without having been checked:
 * it is marked revoked (best effort) and the session is not issued either, so no token of an unchecked
 * row is ever out.
 */
export async function recordUserSession(input: {
  userId: string
  sid: string
  /** The `sit` the token was issued with (newSessionStamp): the row's createdAt. */
  sit: number
  headers?: HeaderSource
  expiresAt?: Date
}): Promise<void> {
  const now = Date.now()
  const seq = invalidations
  let cutoff: Date | null
  try {
    await prisma.userSession.createMany({
      data: [{
        userId: input.userId,
        token: input.sid,
        ...requestOrigin(input.headers),
        // The token's own issue time, so the ledger and the token agree on every cutoff.
        createdAt: new Date(input.sit * 1000),
        expiresAt: input.expiresAt ?? new Date(now + FALLBACK_LIFETIME_MS),
      }],
      skipDuplicates: true,
    })
    const user = await prisma.user.findUnique({ where: { id: input.userId }, select: { sessionsCutoffAt: true } })
    if (!user) throw new Error("user not found")
    cutoff = user.sessionsCutoffAt
  } catch (e) {
    log.error("record session failed", { userId: input.userId, error: String(e) })
    await abandonSession(input.userId, input.sid)
    throw new SessionNotIssuedError("the session could not be recorded")
  }
  if (cutoff && input.sit * 1000 < cutoff.getTime()) {
    await abandonSession(input.userId, input.sid)
    throw new SessionNotIssuedError("the session was signed out before it was recorded")
  }
  // A sign-out heard while this ran may postdate the read above: leave the answer to the next check.
  if (seq === invalidations) remember(input.sid, { revoked: false, checkedAt: now, touchedAt: now, userId: input.userId })
}

/** A session that is not being issued: refused in this process, and its row (if written) off the list. */
async function abandonSession(userId: string, sid: string): Promise<void> {
  const now = Date.now()
  remember(sid, { revoked: true, checkedAt: now, touchedAt: now, userId })
  await prisma.userSession
    .updateMany({ where: { token: sid, userId }, data: { revoked: true } })
    .catch((e) => log.error("abandon session failed", { userId, error: String(e) }))
}

/**
 * Called by the jwt callback on every authenticated request (after the deleted / offboarded /
 * sessionVersion checks). True = this token was signed out (from Settings, or by logging out) and must
 * be refused. A database error answers false, like the rest of that callback: never sign people out
 * because Postgres hiccupped.
 */
export async function sessionRejected(
  token: TokenLike,
  userId: string,
  cutoffAt: Date | null | undefined,
  headers?: HeaderSource,
): Promise<boolean> {
  return (await sessionStatus(token, userId, cutoffAt, headers)) === "rejected"
}

/**
 * sessionRejected's answer with the database error kept apart: "unknown" when the ledger could not be
 * read. The socket handshake (pages/api/socket.ts) refuses "unknown" with an error clients retry, rather
 * than letting a socket in whose revocation it could not check.
 */
export async function sessionStatus(
  token: TokenLike,
  userId: string,
  cutoffAt: Date | null | undefined,
  headers?: HeaderSource,
): Promise<"live" | "rejected" | "unknown"> {
  return checkSession(token, userId, cutoffAt, headers, true)
}

async function checkSession(
  token: TokenLike,
  userId: string,
  cutoffAt: Date | null | undefined,
  headers: HeaderSource,
  mayRepeat: boolean,
): Promise<"live" | "rejected" | "unknown"> {
  const key = sessionKeyOf(token)
  if (!key) return "live"
  const now = Date.now()
  let entry = cache.get(key)
  if (entry?.revoked) return "rejected"
  try {
    if (!entry || now - entry.checkedAt > RECHECK_MS) {
      const seq = invalidations
      const [row, revokedRow] = await Promise.all([
        prisma.userSession.findUnique({ where: { token: key }, select: { revoked: true, lastActiveAt: true, userId: true } }),
        prisma.revokedSession.findUnique({ where: { sid: key }, select: { sid: true } }),
      ])
      let revoked = Boolean(revokedRow) || Boolean(row?.revoked) || (row != null && row.userId !== userId)
      let touchedAt = row?.lastActiveAt.getTime() ?? now
      if (!row && !revoked) {
        const issued = issuedAtOf(token)
        const iatMs = issued !== null ? issued * 1000 : null
        if (cutoffAt && iatMs !== null && iatMs < cutoffAt.getTime()) {
          // Signed in before "Sign out other sessions" and silent since: it was one of the others.
          revoked = true
        } else {
          const expMs = typeof token.exp === "number" ? token.exp * 1000 : now + FALLBACK_LIFETIME_MS
          await prisma.userSession.createMany({
            data: [{
              userId,
              token: key,
              ...requestOrigin(headers),
              createdAt: new Date(iatMs ?? now),
              lastActiveAt: new Date(now),
              expiresAt: new Date(expMs),
            }],
            skipDuplicates: true,
          })
          touchedAt = now
          // "Sign out other sessions" may have run between the cutoff read above and this row's insert:
          // it stamps the cutoff first and then revokes the rows it finds (revokeOtherSessions), so either
          // it found this row, or the cutoff is visible now. Read it again and end this one if so.
          if (iatMs !== null) {
            let fresh: { sessionsCutoffAt: Date | null } | null
            try {
              fresh = await prisma.user.findUnique({ where: { id: userId }, select: { sessionsCutoffAt: true } })
            } catch (e) {
              // Not checked against the cutoff: take the row out again, so it is never trusted unchecked;
              // the next check judges this token by its issue time again. This one answers "unknown".
              await prisma.userSession.deleteMany({ where: { token: key, userId, revoked: false } }).catch(() => null)
              throw e
            }
            if (fresh?.sessionsCutoffAt && iatMs < fresh.sessionsCutoffAt.getTime()) {
              revoked = true
              await prisma.userSession.updateMany({ where: { token: key, userId }, data: { revoked: true } })
            }
          }
        }
      }
      entry = { revoked, checkedAt: now, touchedAt, userId }
      if (!revoked && seq !== invalidations) {
        // Something was signed out while this read was in flight: its "live" may predate that.
        return mayRepeat ? checkSession(token, userId, cutoffAt, headers, false) : cache.get(key)?.revoked ? "rejected" : "live"
      }
      remember(key, entry)
      if (cache.get(key)?.revoked) return "rejected"
    }
    if (now - entry.touchedAt > TOUCH_EVERY_MS) {
      entry.touchedAt = now
      const origin = requestOrigin(headers)
      void prisma.userSession
        .updateMany({
          where: { token: key, revoked: false },
          data: {
            lastActiveAt: new Date(now),
            ...(origin.ipAddress && { ipAddress: origin.ipAddress }),
            ...(origin.userAgent && { userAgent: origin.userAgent }),
            ...(origin.client && { client: origin.client }),
          },
        })
        .catch((e) => log.error("touch session failed", { error: String(e) }))
    }
  } catch (e) {
    log.error("session check failed", { error: String(e) })
    return "unknown"
  }
  return "live"
}

/**
 * Which of a user's sessions were signed out, as precisely as the revocation knows it, so that a login made
 * after it (a new session) is never caught:
 *   sids          exactly those sessions (logout, Settings > Active sessions, the rows "sign out other
 *                 sessions" revoked);
 *   issuedBefore  the cutoff of "sign out other sessions" (ms; `exceptSid` is the kept session): the socket
 *                 server checks the user's sockets against the database by sessionStatus's rule (the
 *                 ledger row when there is one, else issuedAtOf vs the cutoff) rather than judging times;
 *   belowVersion  tokens the version check now refuses (a sessionVersion bump);
 *   all           every session (offboarding: nobody can sign in after it).
 */
export type EndedSessions =
  | { sids: string[] }
  | { issuedBefore: number; exceptSid: string | null }
  | { belowVersion: number }
  | { all: true }

/**
 * A socket is authenticated once, at its handshake (pages/api/socket.ts): tell the socket server, in every
 * process (lib/realtime-bridge.ts), to close the live sockets of sessions that were just signed out, so
 * they have to pass the handshake again. Never throws.
 */
export function endLiveSockets(userId: string, scope: EndedSessions): void {
  try {
    eventBus.emit(BUS_EVENTS.SESSIONS_ENDED, { userId, ...scope })
  } catch (e) {
    log.error("end live sockets failed", { userId, error: String(e) })
  }
}

/**
 * Drop this process's cached "live" answers for these keys, so the next check reads the database. For a
 * revocation made by the other process (its SESSIONS_ENDED arrives over the bridge): without it a socket
 * closed here could reconnect on a "live" answer up to RECHECK_MS old.
 */
export function forgetSessionKeys(keys: string[]): void {
  invalidations++
  for (const k of keys) if (cache.get(k)?.revoked === false) cache.delete(k)
}

/** The same for every cached session of this user but `exceptKey` (sign out other sessions, a version bump). */
export function forgetUserSessions(userId: string, exceptKey: string | null): void {
  invalidations++
  for (const [k, e] of cache) if (e.userId === userId && !e.revoked && k !== exceptKey) cache.delete(k)
}

/**
 * The periodic re-check of live sockets (pages/api/socket.ts): many sessions in two queries, by the same
 * rule as sessionStatus but read-only (no row is created, nothing is touched). Returns the keys that are
 * signed out, and caches those as revoked. Throws on a database error: the caller re-checks sooner.
 */
export async function signedOutSessionKeys(
  /** `iat`: the session's issue time in whole seconds (issuedAtOf). */
  items: Array<{ key: string; userId: string; iat: number | null }>,
  cutoffs: Map<string, Date | null>,
): Promise<Set<string>> {
  const out = new Set<string>()
  const keys = [...new Set(items.map((i) => i.key))]
  if (keys.length === 0) return out
  const [rows, revokedRows] = await Promise.all([
    prisma.userSession.findMany({ where: { token: { in: keys } }, select: { token: true, revoked: true, userId: true } }),
    prisma.revokedSession.findMany({ where: { sid: { in: keys } }, select: { sid: true } }),
  ])
  const byKey = new Map(rows.map((r) => [r.token, r]))
  const revokedKeys = new Set(revokedRows.map((r) => r.sid))
  const now = Date.now()
  for (const { key, userId, iat } of items) {
    const row = byKey.get(key)
    const cutoff = cutoffs.get(userId)
    const revoked =
      cache.get(key)?.revoked === true || revokedKeys.has(key) || Boolean(row?.revoked) || (row != null && row.userId !== userId) ||
      (!row && cutoff != null && iat !== null && iat * 1000 < cutoff.getTime())
    if (!revoked) continue
    out.add(key)
    remember(key, { revoked: true, checkedAt: now, touchedAt: now, userId })
  }
  return out
}

/**
 * Sign these sessions out: the rows are marked revoked (they leave the list) and each key goes into
 * RevokedSession, which the jwt callback also honours. Takes effect in this process at once.
 */
export async function revokeSessionKeys(userId: string, keys: string[]): Promise<number> {
  if (keys.length === 0) return 0
  const now = Date.now()
  const rows = await prisma.userSession.findMany({ where: { userId, token: { in: keys } }, select: { token: true, expiresAt: true } })
  const expiry = new Map(rows.map((r) => [r.token, r.expiresAt]))
  const result = await prisma.userSession.updateMany({ where: { userId, token: { in: keys }, revoked: false }, data: { revoked: true } })
  await prisma.revokedSession.createMany({
    data: keys.map((sid) => ({ sid, userId, expiresAt: expiry.get(sid) ?? new Date(now + FALLBACK_LIFETIME_MS) })),
    skipDuplicates: true,
  })
  invalidations++
  for (const k of keys) remember(k, { revoked: true, checkedAt: now, touchedAt: now, userId })
  endLiveSockets(userId, { sids: keys })
  // Housekeeping: revocations past their token's expiry mean nothing.
  await prisma.revokedSession.deleteMany({ where: { expiresAt: { lt: new Date(now) } } }).catch(() => null)
  return result.count
}

/**
 * "Issued before the cutoff", the same in every place that asks (the ledger rows here, the jwt callback and
 * handshake via sessionStatus, the sockets via SESSIONS_ENDED): a token's `iat` is whole seconds, so the
 * cutoff is put on the next whole second. Then `iat * 1000 < cutoff` is exact: every token issued before
 * it is caught, and a login made after it — even in the same second as the click — is not.
 */
export function cutoffAfter(ms: number): number {
  return Math.floor(ms / 1000) * 1000 + 1000
}

/**
 * Every session of this user except `keepKey` that was issued before now: rows revoked, and a cutoff so
 * that a token which has not shown up since (no row yet) is refused too. A login made after the cutoff is
 * left alone. Waits for the cutoff (under a second) so every row issued before it is already written.
 */
export async function revokeOtherSessions(userId: string, keepKey: string | null): Promise<number> {
  // Cutoff first, rows second: a row created concurrently is either found here or, when its creator
  // reads the cutoff again after inserting (sessionStatus), refused there.
  const cutoff = new Date(cutoffAfter(Date.now()))
  await prisma.user.update({ where: { id: userId }, data: { sessionsCutoffAt: cutoff } })
  const wait = cutoff.getTime() - Date.now()
  if (wait > 0) await new Promise((r) => setTimeout(r, wait))
  const rows = await prisma.userSession.findMany({
    where: { userId, revoked: false, createdAt: { lt: cutoff }, ...(keepKey && { token: { not: keepKey } }) },
    select: { token: true },
  })
  const revoked = await revokeSessionKeys(userId, rows.map((r) => r.token))
  // Also a socket whose session has no row (its handshake could not record one): issued before the cutoff.
  endLiveSockets(userId, { issuedBefore: cutoff.getTime(), exceptSid: keepKey })
  return revoked
}

/**
 * After a sessionVersion bump (password reset, admin reset, password change from the web) every
 * existing token is already refused by the version check; this only takes their rows off the list.
 * `bumpedAt` is a time taken BEFORE the bump: only rows issued before it are touched, so a login made after
 * the bump (it carries the new version) keeps its row. Rows of the bump's own second are left too (a lazily
 * recorded row holds its token's whole-second iat, so it cannot be told from a login just after): the
 * version check refuses those tokens anyway, and they leave the list when they expire.
 */
export async function markSessionsEnded(userId: string, bumpedAt: Date, keepKey?: string | null): Promise<void> {
  try {
    await prisma.userSession.updateMany({
      where: {
        userId,
        revoked: false,
        createdAt: { lt: new Date(Math.floor(bumpedAt.getTime() / 1000) * 1000) },
        ...(keepKey && { token: { not: keepKey } }),
      },
      data: { revoked: true },
    })
  } catch (e) {
    log.error("mark sessions ended failed", { userId, error: String(e) })
  }
  await endSocketsBelowCurrentVersion(userId)
}

/**
 * After a sessionVersion bump: close the sockets whose token the version check now refuses. A login after
 * the bump carries the new version and is left alone. If the version cannot be read, the periodic
 * re-check in pages/api/socket.ts closes them within its bound.
 */
export async function endSocketsBelowCurrentVersion(userId: string): Promise<void> {
  try {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { sessionVersion: true } })
    if (user) endLiveSockets(userId, { belowVersion: user.sessionVersion })
  } catch (e) {
    log.error("end sockets after version bump failed", { userId, error: String(e) })
  }
}

/** The caller's own session token, decoded from the session cookie (web and apps send the same cookie). */
export async function readSessionToken(req: { cookies: { get(name: string): { value: string } | undefined } }): Promise<TokenLike | null> {
  const secret = process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET
  const cookieName = getSessionCookieName()
  const raw = req.cookies.get(cookieName)?.value
  if (!secret || !raw) return null
  try {
    const token = ((await decode({ token: raw, secret, salt: cookieName })) as TokenLike | null) ?? null
    return token ? await normalizeTokenUserId(token as Record<string, unknown>) as TokenLike : null
  } catch {
    return null
  }
}
