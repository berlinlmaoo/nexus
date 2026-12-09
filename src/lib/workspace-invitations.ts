import prisma from "@/lib/prisma"
import { WORKSPACE_HIERARCHY } from "@/lib/rbac"
import type { AttendanceRole, Prisma, WorkspaceRole } from "@/generated/prisma/client"
import { logAudit } from "@/lib/audit"
import { notifyWorkspaceInvitation } from "@/lib/notification-service"
import { sendEmail, workspaceInvitationEmail } from "@/lib/email"
import { ORG_WORKSPACE_ID } from "@/lib/org"
import { isPrimaryWorkspace } from "@/lib/primary-team"
import { WORKSPACE_REFERENCES_SQL, workspaceBlockersSql, type WorkspaceReference } from "@/lib/workspace-emptiness"

// Workspace invitations need the invitee's consent (security fix, owner 9 Dec 2026).
//
// POST /api/workspaces/members used to make an EXISTING account a WorkspaceMember on the spot. Every self-signup is
// One Above All of their own personal workspace, so anyone could pull anyone in, then read their personal phone
// number, open a DM with them, and (absorbPersonalWorkspace) delete their personal workspace. Now an existing
// account gets a PENDING WorkspaceInvitation; only the invitee's own accept creates the membership.

/** How long a pending invitation stays answerable (owner decision 9 Dec 2026). Re-inviting refreshes it. */
export const INVITATION_TTL_DAYS = 14

/** Invitations one inviter may create per hour, across every workspace (owner decision 9 Dec 2026). */
export const INVITE_RATE_LIMIT = { limit: 20, windowSeconds: 60 * 60 }

export function invitationExpiresAt(now = new Date()): Date {
  return new Date(now.getTime() + INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000)
}

export function isInvitationExpired(inv: { expiresAt: Date | string }, now = new Date()): boolean {
  return new Date(inv.expiresAt).getTime() <= now.getTime()
}

/** Caller's tier in a workspace (One Above All 4 … Staff 1, none 0). */
export function workspaceTier(role: string | null | undefined): number {
  return WORKSPACE_HIERARCHY[role as WorkspaceRole] ?? 0
}

/** Same rule as inviting: strictly below your tier, or anything for One Above All. */
export function canAssignWorkspaceRole(tier: number, targetRole: string): boolean {
  return tier === 4 || tier > (WORKSPACE_HIERARCHY[targetRole as WorkspaceRole] ?? 99)
}

/**
 * Accounts that sign up WITHOUT a workspace code get a personal workspace (register/verify, One Above All there), and
 * every path that picks the active workspace uses the oldest joinedAt. So joining another workspace changes nothing
 * they see unless the personal one goes. The invitee may therefore ask, when accepting, for ONE workspace to be
 * deleted: the one the accept screen named (`deleteWorkspaceId`). Consent is bound to that id; no other workspace is
 * ever touched (PR #8 review round 4: a boolean let one "yes" delete every empty workspace the user owned).
 *
 * Deleting is irreversible and cascades into every table that references the workspace, so it must be:
 *  - not the invited workspace, not the company workspace, not the primary workspace;
 *  - one where the accepting user is One Above All;
 *  - empty: no row in any table with a foreign key to "Workspace" (read from pg_constraint, lib/workspace-emptiness.ts)
 *    apart from the user's own One Above All membership.
 * `lockDeletableWorkspace` checks all of that inside the accept transaction after locking the Workspace row FOR UPDATE
 * (a concurrent insert into any referencing table waits for the commit), so the conditions still hold when the
 * DELETE runs in the same transaction.
 */
export type DeleteWorkspaceIneligible = "not-found" | "not-owner" | "invited-workspace" | "protected" | "not-empty"

type RawClient = Pick<Prisma.TransactionClient, "$queryRaw" | "$queryRawUnsafe">

async function workspaceBlockers(db: Pick<Prisma.TransactionClient, "$queryRawUnsafe">, workspaceId: string, userId: string): Promise<string[]> {
  const refs = await db.$queryRawUnsafe<WorkspaceReference[]>(WORKSPACE_REFERENCES_SQL)
  const rows = await db.$queryRawUnsafe<Array<{ table: string }>>(workspaceBlockersSql(refs), workspaceId, userId)
  return rows.map((r) => r.table)
}

function isProtectedWorkspace(w: { id: string; name: string; slug: string }): boolean {
  return w.id === ORG_WORKSPACE_ID || isPrimaryWorkspace(w)
}

/** Inside a transaction: lock `workspaceId` and decide whether `userId` may delete it now. Writes nothing. */
export async function lockDeletableWorkspace(
  tx: RawClient, userId: string, workspaceId: string, invitedWorkspaceId: string,
): Promise<{ ok: true; workspace: { id: string; name: string } } | { ok: false; reason: DeleteWorkspaceIneligible; blockers?: string[] }> {
  if (workspaceId === invitedWorkspaceId) return { ok: false, reason: "invited-workspace" }
  const ws = (await tx.$queryRaw<Array<{ id: string; name: string; slug: string }>>`
    SELECT "id", "name", "slug" FROM "Workspace" WHERE "id" = ${workspaceId} FOR UPDATE`)[0]
  if (!ws) return { ok: false, reason: "not-found" }
  const mine = (await tx.$queryRaw<Array<{ role: string }>>`
    SELECT "role" FROM "WorkspaceMember" WHERE "userId" = ${userId} AND "workspaceId" = ${workspaceId} FOR SHARE`)[0]
  // Not a member at all: the same answer as a workspace that does not exist, so ids cannot be probed.
  if (!mine) return { ok: false, reason: "not-found" }
  if (mine.role !== "ONE_ABOVE_ALL") return { ok: false, reason: "not-owner" }
  if (isProtectedWorkspace(ws)) return { ok: false, reason: "protected" }
  const blockers = await workspaceBlockers(tx, workspaceId, userId)
  if (blockers.length > 0) return { ok: false, reason: "not-empty", blockers }
  return { ok: true, workspace: { id: ws.id, name: ws.name } }
}

/**
 * The workspaces the accept screen may offer to delete for `userId` (no lock: advisory, the accept re-checks under
 * lock). Each is one they are One Above All of, not protected, and empty right now.
 */
export async function deletableWorkspacesOf(userId: string): Promise<Array<{ id: string; name: string }>> {
  const rows = await prisma.workspaceMember.findMany({
    where: { userId },
    select: { role: true, workspace: { select: { id: true, name: true, slug: true } } },
  })
  const out: Array<{ id: string; name: string }> = []
  for (const r of rows) {
    if (r.role !== "ONE_ABOVE_ALL" || isProtectedWorkspace(r.workspace)) continue
    try {
      if ((await workspaceBlockers(prisma, r.workspace.id, userId)).length === 0) out.push({ id: r.workspace.id, name: r.workspace.name })
    } catch (e) {
      console.error("[invitations] emptiness check failed; not offering the workspace", r.workspace.id, e)
    }
  }
  return out
}

/**
 * Create or refresh the pending invitation of an EXISTING account, then tell the invitee (in-app + push + email).
 * Never creates a WorkspaceMember: only the invitee's accept does. Used by POST /api/workspaces/members and by
 * POST /api/teams add-member, the two places that could pull an existing account into a workspace. The caller has
 * already checked that the inviter may invite with this role, and the rate limit.
 */
export async function inviteExistingAccount(opts: {
  workspace: { id: string; name: string }
  invitee: { id: string; name: string; email: string }
  inviterId: string
  role: WorkspaceRole
  attendanceRole?: AttendanceRole
  absorbPersonalWorkspace?: boolean
  request?: Request
  /** Where it came from, for the audit row. */
  via: string
}) {
  const fields = {
    role: opts.role,
    attendanceRole: opts.attendanceRole ?? "NONE",
    inviterId: opts.inviterId,
    absorbPersonalWorkspace: opts.absorbPersonalWorkspace === true,
    status: "PENDING" as const,
    expiresAt: invitationExpiresAt(),
    respondedAt: null,
  }
  const invitation = await prisma.workspaceInvitation.upsert({
    where: { workspaceId_inviteeId: { workspaceId: opts.workspace.id, inviteeId: opts.invitee.id } },
    create: { ...fields, workspaceId: opts.workspace.id, inviteeId: opts.invitee.id },
    // Same row and id, so the version moves: an accept/decline/cancel sent for what was shown before is refused.
    update: { ...fields, version: { increment: 1 } },
  })

  logAudit({ action: "create", entityType: "workspace_invitation", entityId: invitation.id, entityName: opts.invitee.email, userId: opts.inviterId, request: opts.request, metadata: { via: opts.via, role: opts.role, attendanceRole: fields.attendanceRole, workspaceId: opts.workspace.id, inviteeId: opts.invitee.id, expiresAt: invitation.expiresAt.toISOString() } })

  const inviter = await prisma.user.findUnique({ where: { id: opts.inviterId }, select: { name: true, email: true } })
  const inviterName = inviter?.name?.trim() || inviter?.email || "Someone"
  const workspaceName = opts.workspace.name || "a workspace"

  try {
    await notifyWorkspaceInvitation({ userId: opts.invitee.id, invitationId: invitation.id, workspaceName, invitedByName: inviterName, actorId: opts.inviterId })
  } catch (e) {
    console.error("[invitations] notification failed", e)
  }

  let emailSent = false
  try {
    const payload = workspaceInvitationEmail({ recipientName: opts.invitee.name, inviterName, workspaceName })
    emailSent = await sendEmail({ ...payload, to: opts.invitee.email })
    if (!emailSent) console.error("[invitations] email NOT sent to", opts.invitee.email)
  } catch (e) {
    console.error("[invitations] email failed", e)
  }

  return { invitation, emailSent }
}

/** What the invitee sees of their own invitation. */
export function inviteeView(deletable: Array<{ id: string; name: string }>, inv: {
  id: string; version: number; role: string; attendanceRole: string; status: string; absorbPersonalWorkspace: boolean
  createdAt: Date; expiresAt: Date
  workspace: { id: string; name: string }
  inviter: { id: string; name: string | null; avatar: string | null }
}) {
  return {
    id: inv.id,
    /** Send it back with accept/decline. */
    version: inv.version,
    workspaceId: inv.workspace.id,
    workspaceName: inv.workspace.name,
    role: inv.role,
    attendanceRole: inv.attendanceRole,
    status: inv.status,
    /** The inviter suggested moving out of an empty personal workspace; the invitee decides on accept. */
    suggestAbsorbPersonalWorkspace: inv.absorbPersonalWorkspace,
    /** Workspaces the accept screen may offer to delete (send one id as `deleteWorkspaceId`). Never the invited one. */
    deletableWorkspaces: deletable.filter((w) => w.id !== inv.workspace.id),
    inviter: { id: inv.inviter.id, name: inv.inviter.name, avatar: inv.inviter.avatar },
    createdAt: inv.createdAt,
    expiresAt: inv.expiresAt,
  }
}

/**
 * What the inviting side (tier >= 3 of that workspace) sees while an invitation is pending: who, which role, who
 * invited, when, until when. Never the phone number or anything else a member's row would show (owner decision 9 Dec 2026).
 */
export function adminView(inv: {
  id: string; version: number; role: string; attendanceRole: string; status: string; createdAt: Date; expiresAt: Date
  invitee: { id: string; name: string | null; email: string; avatar: string | null }
  inviter: { id: string; name: string | null; avatar: string | null }
}, now = new Date()) {
  return {
    id: inv.id,
    /** Send it back with cancel. */
    version: inv.version,
    status: inv.status,
    expired: inv.status === "PENDING" && isInvitationExpired(inv, now),
    role: inv.role,
    attendanceRole: inv.attendanceRole,
    invitee: { id: inv.invitee.id, name: inv.invitee.name, email: inv.invitee.email, avatar: inv.invitee.avatar },
    inviter: { id: inv.inviter.id, name: inv.inviter.name, avatar: inv.inviter.avatar },
    createdAt: inv.createdAt,
    expiresAt: inv.expiresAt,
  }
}

/** The `version` a client sends back with accept/decline/cancel: a positive integer, or null when missing/invalid. */
export function parseInvitationVersion(v: unknown): number | null {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : null
}

/** 400 when the client did not say which version it was shown. */
export const VERSION_REQUIRED = { error: "Send the invitation's version (from the invitation list).", code: "VERSION_REQUIRED" } as const

/** 409 body when the invitation changed (re-invited with another role or inviter) since the client was shown it. */
export function invitationChangedBody(currentVersion: number) {
  return {
    error: "This invitation was changed since you saw it. Reload it and look again.",
    code: "INVITATION_CHANGED",
    status: "changed",
    version: currentVersion,
  } as const
}

/** The row as read under FOR UPDATE inside a transaction. */
export type LockedInvitation = {
  id: string; workspaceId: string; inviteeId: string; inviterId: string; role: WorkspaceRole; attendanceRole: AttendanceRole
  status: string; version: number; expiresAt: Date
}
