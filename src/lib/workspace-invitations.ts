import prisma from "@/lib/prisma"
import { WORKSPACE_HIERARCHY } from "@/lib/rbac"
import type { AttendanceRole, WorkspaceRole } from "@/generated/prisma/client"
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
 * they see unless the personal one goes. Only ever called on the invitee's own accept, with their own
 * absorbPersonalWorkspace: true (it used to run on the inviter's say-so).
 *
 * Deleting a workspace is irreversible and cascades into every table that references it, so (ARGUS review of PR #8)
 * only one the invitee SOLELY OWNS and that holds NOTHING ELSE is deleted:
 *  - candidates: they are its One Above All, and it is neither the company workspace nor the primary one;
 *  - each is deleted in its own transaction that first locks the Workspace row FOR UPDATE. Any concurrent insert into
 *    a table with a foreign key to it needs a key-share lock on that row, so it waits for our commit (and then fails
 *    on the missing workspace) instead of being deleted with it;
 *  - under that lock, the tables referencing "Workspace" are read from the database's own foreign keys
 *    (lib/workspace-emptiness.ts), not from a hand-kept list, and the workspace is deleted only if none of them
 *    holds a row for it apart from the invitee's own One Above All membership.
 * Anything else, or any error, keeps the workspace and reports it in `kept`.
 */
export async function absorbPersonalWorkspaces(userId: string, keepWorkspaceId: string): Promise<{ absorbed: string[]; kept: string[] }> {
  const absorbed: string[] = []
  const kept: string[] = []
  const others = await prisma.workspaceMember.findMany({
    where: { userId, workspaceId: { not: keepWorkspaceId } },
    select: { role: true, workspace: { select: { id: true, name: true, slug: true } } },
  })
  for (const o of others) {
    const w = o.workspace
    if (o.role !== "ONE_ABOVE_ALL" || w.id === ORG_WORKSPACE_ID || isPrimaryWorkspace(w)) { kept.push(w.name); continue }
    try {
      const outcome = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Workspace" WHERE "id" = ${w.id} FOR UPDATE`
        const owner = await tx.$queryRaw<unknown[]>`
          SELECT 1 FROM "WorkspaceMember" WHERE "workspaceId" = ${w.id} AND "userId" = ${userId} AND "role" = 'ONE_ABOVE_ALL'`
        if (owner.length === 0) return { deleted: false, blockers: ["not-sole-owner"] }
        const refs = await tx.$queryRawUnsafe<WorkspaceReference[]>(WORKSPACE_REFERENCES_SQL)
        const blockers = await tx.$queryRawUnsafe<Array<{ table: string }>>(workspaceBlockersSql(refs), w.id, userId)
        if (blockers.length > 0) return { deleted: false, blockers: blockers.map((b) => b.table) }
        const n = await tx.$executeRaw`DELETE FROM "Workspace" WHERE "id" = ${w.id}`
        return { deleted: n === 1, blockers: [] as string[] }
      })
      if (outcome.deleted) absorbed.push(w.name)
      else {
        kept.push(w.name)
        console.info("[invitations] personal workspace kept, not empty", w.id, outcome.blockers)
      }
    } catch (e) {
      console.error("[invitations] personal workspace not deleted, kept", w.id, e)
      kept.push(w.name)
    }
  }
  return { absorbed, kept }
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
export function inviteeView(inv: {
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
