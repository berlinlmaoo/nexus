import type { Prisma } from "@/generated/prisma/client"
import prisma from "@/lib/prisma"
import { sessionKeyOf } from "@/lib/user-sessions"

/**
 * Binds the issuing of a standing credential (MCP token, OAuth code or token, passkey, session) to the
 * account's credential state at the moment the caller was authorized.
 *
 * A password reset or change bumps sessionVersion and/or replaces the password hash, revokes sessions,
 * and deletes the credentials (lib/credential-revocation.ts), all in one transaction that holds the
 * User row's lock. An issuing route reads the state when it authorizes the caller, then, inside the
 * transaction that writes the credential, locks the same row (lockCredentialState) and refuses if
 * anything changed. Either the credential is written first and the revocation deletes it, or the
 * revocation lands first and the issue is refused: a check passed before a reset can no longer
 * complete after it.
 */

export type CredentialState = {
  sessionVersion: number
  password: string | null
  sessionsCutoffAt: Date | null
  deactivatedAt: Date | null
}

type Db = Pick<Prisma.TransactionClient, "user">

/** The state as it is now, read without a lock: taken when the caller is authorized. */
export async function readCredentialState(userId: string, db: Db = prisma): Promise<CredentialState | null> {
  return db.user.findUnique({
    where: { id: userId },
    select: { sessionVersion: true, password: true, sessionsCutoffAt: true, deactivatedAt: true },
  })
}

/** Locks the User row for the rest of the transaction (SELECT … FOR UPDATE) and returns its state. */
export async function lockCredentialState(tx: Prisma.TransactionClient, userId: string): Promise<CredentialState | null> {
  const rows = await tx.$queryRaw<CredentialState[]>`
    SELECT "sessionVersion", "password", "sessionsCutoffAt", "deactivatedAt" FROM "User" WHERE "id" = ${userId} FOR UPDATE`
  return rows[0] ?? null
}

const time = (d: Date | null | undefined) => (d ? new Date(d).getTime() : null)

/** Whether the account's credentials are unchanged since `before`, and the account is still active. */
export function sameCredentialState(before: CredentialState | null, now: CredentialState | null): boolean {
  if (!before || !now) return false
  if (now.deactivatedAt) return false
  return (
    Number(before.sessionVersion) === Number(now.sessionVersion) &&
    before.password === now.password &&
    time(before.sessionsCutoffAt) === time(now.sessionsCutoffAt)
  )
}

/** Thrown inside an issuing transaction to roll it back; the route answers as if unauthorized. */
export class CredentialStateChanged extends Error {
  constructor() {
    super("Account credentials changed while this request was in flight")
    this.name = "CredentialStateChanged"
  }
}

/**
 * For a route authorized by a session (cookie or the app's copy of it): call inside the write
 * transaction. Locks the User row and throws CredentialStateChanged unless the state still equals
 * `before`, the session still carries the current sessionVersion, and the session has not been
 * signed out since (lib/user-sessions.ts).
 */
export async function assertSessionStillValid(
  tx: Prisma.TransactionClient,
  userId: string,
  before: CredentialState | null,
  sessionToken: Record<string, unknown> | null,
): Promise<void> {
  const now = await lockCredentialState(tx, userId)
  if (!sameCredentialState(before, now) || !now) throw new CredentialStateChanged()
  if (!sessionToken || Number(sessionToken.sessionVersion) !== Number(now.sessionVersion)) throw new CredentialStateChanged()
  const key = sessionKeyOf(sessionToken)
  if (!key) throw new CredentialStateChanged()
  const [row, revoked] = await Promise.all([
    tx.userSession.findUnique({ where: { token: key }, select: { revoked: true, userId: true } }),
    tx.revokedSession.findUnique({ where: { sid: key }, select: { sid: true } }),
  ])
  if (revoked || row?.revoked || (row && row.userId !== userId)) throw new CredentialStateChanged()
  if (!row && now.sessionsCutoffAt && typeof sessionToken.iat === "number" && sessionToken.iat * 1000 < now.sessionsCutoffAt.getTime()) {
    throw new CredentialStateChanged()
  }
}
