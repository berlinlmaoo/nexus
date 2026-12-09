import prisma from "@/lib/prisma"
import { WORKSPACE_HIERARCHY } from "@/lib/rbac"
import type { AttendanceRole, WorkspaceRole } from "@/generated/prisma/client"
import { logAudit } from "@/lib/audit"
import { notifyWorkspaceInvitation } from "@/lib/notification-service"
import { sendEmail, workspaceInvitationEmail } from "@/lib/email"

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
 * they see unless the personal one goes: an EMPTY personal workspace (only them, no projects/teams/attendance/vault)
 * is deleted; a non-empty one is left alone and reported back.
 *
 * Only ever called on the invitee's own accept, with their own absorbPersonalWorkspace: true. It used to run on the
 * inviter's say-so, which let any self-signup delete another self-signup's personal workspace.
 */
export async function absorbPersonalWorkspaces(userId: string, keepWorkspaceId: string): Promise<{ absorbed: string[]; kept: string[] }> {
  const absorbed: string[] = []
  const kept: string[] = []
  const others = await prisma.workspaceMember.findMany({
    where: { userId, workspaceId: { not: keepWorkspaceId } },
    select: {
      id: true,
      workspace: {
        select: {
          id: true, name: true,
          _count: { select: { members: true, projects: true, teams: true, attendanceRecords: true, vaultItems: true } },
        },
      },
    },
  })
  for (const o of others) {
    const c = o.workspace._count
    const empty = c.members === 1 && c.projects === 0 && c.teams === 0 && c.attendanceRecords === 0 && c.vaultItems === 0
    if (!empty) { kept.push(o.workspace.name); continue }
    try {
      await prisma.workspace.delete({ where: { id: o.workspace.id } })
      absorbed.push(o.workspace.name)
    } catch (e) {
      // A child table without a cascade. Dropping the membership is enough to make the new workspace their home,
      // since no older membership is left.
      console.error("[invitations] could not delete personal workspace, dropping the membership only", o.workspace.id, e)
      await prisma.workspaceMember.delete({ where: { id: o.id } })
      absorbed.push(o.workspace.name)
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
    update: fields,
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
  id: string; role: string; attendanceRole: string; status: string; absorbPersonalWorkspace: boolean
  createdAt: Date; expiresAt: Date
  workspace: { id: string; name: string }
  inviter: { id: string; name: string | null; avatar: string | null }
}) {
  return {
    id: inv.id,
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
  id: string; role: string; attendanceRole: string; status: string; createdAt: Date; expiresAt: Date
  invitee: { id: string; name: string | null; email: string; avatar: string | null }
  inviter: { id: string; name: string | null; avatar: string | null }
}, now = new Date()) {
  return {
    id: inv.id,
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
