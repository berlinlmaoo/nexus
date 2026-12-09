export const dynamic = "force-dynamic"

import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import prisma from "@/lib/prisma"
import { logAudit } from "@/lib/audit"
import { syncUserRoomsSafe } from "@/lib/chat-membership"
import { ensureUserInPrimaryWorkspaceTeam, isPrimaryWorkspace } from "@/lib/primary-team"
import { syncTeamMemberAccess } from "@/lib/team-sync"
import {
  canAssignWorkspaceRole, invitationChangedBody, isInvitationExpired, lockDeletableWorkspace, parseInvitationVersion,
  VERSION_REQUIRED, workspaceTier, type DeleteWorkspaceIneligible, type LockedInvitation,
} from "@/lib/workspace-invitations"

/**
 * POST /api/workspaces/invitations/[invitationId]/accept: the invitee joins (security fix, owner 9 Dec 2026).
 *
 * Body: { version: number, deleteWorkspaceId?: string }
 *  - `version`: the one the invitee was shown (GET /api/workspaces/invitations). A re-invite since then bumps it and
 *    the accept is refused with 409 INVITATION_CHANGED, so nobody accepts a role they never saw.
 *  - `deleteWorkspaceId`: the ONE workspace the invitee agreed to delete on the accept screen (one of the invitation's
 *    `deletableWorkspaces`). Only that workspace is ever deleted, and only if, under lock, it is still theirs (One Above
 *    All), empty, not protected and not the invited one. Otherwise 409 DELETE_WORKSPACE_NOT_ELIGIBLE and NOTHING
 *    happens: no deletion and no accept. The old boolean `absorbPersonalWorkspace` is refused (400), because it did
 *    not say which workspace the user agreed to lose.
 *
 * Only the invitee can accept; anyone else gets 404, the same as for an invitation that does not exist.
 * Everything is decided and written in one transaction: the invitation is read FOR UPDATE, the inviter's membership
 * FOR SHARE, the workspace to delete FOR UPDATE; the role written is the role of the version accepted.
 */
const INELIGIBLE_MESSAGE: Record<DeleteWorkspaceIneligible, string> = {
  "not-found": "That workspace was not found.",
  "not-owner": "You can only delete a workspace you are One Above All of.",
  "invited-workspace": "You cannot delete the workspace you are joining.",
  protected: "This workspace cannot be deleted.",
  "not-empty": "That workspace is not empty any more, so it was not deleted. Nothing was changed; accept again without deleting it, or empty it first.",
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ invitationId: string }> }) {
  try {
    const session = await auth()
    if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    const userId = session.user.id
    const { invitationId } = await params

    let body: Record<string, unknown> = {}
    try {
      body = (await req.json()) ?? {}
    } catch {
      // No body: treated as no version.
    }

    const inv = await prisma.workspaceInvitation.findUnique({
      where: { id: invitationId },
      include: { workspace: { select: { id: true, name: true, slug: true } } },
    })
    if (!inv || inv.inviteeId !== userId) return NextResponse.json({ error: "Invitation not found" }, { status: 404 })
    const seen = parseInvitationVersion(body.version)
    if (seen == null) return NextResponse.json(VERSION_REQUIRED, { status: 400 })

    const rawDelete = body.deleteWorkspaceId
    if (rawDelete !== undefined && rawDelete !== null && (typeof rawDelete !== "string" || !rawDelete.trim() || rawDelete.length > 64)) {
      return NextResponse.json({ error: "deleteWorkspaceId must be a workspace id.", code: "INVALID_DELETE_WORKSPACE_ID" }, { status: 400 })
    }
    const deleteWorkspaceId = typeof rawDelete === "string" ? rawDelete.trim() : null
    if (body.absorbPersonalWorkspace === true && !deleteWorkspaceId) {
      return NextResponse.json({ error: "Say which workspace to delete: send deleteWorkspaceId (from the invitation's deletableWorkspaces).", code: "DELETE_WORKSPACE_ID_REQUIRED" }, { status: 400 })
    }

    type Outcome =
      | { kind: "answered"; status: string }
      | { kind: "changed"; version: number }
      | { kind: "expired" }
      | { kind: "invalid" }
      | { kind: "ineligible"; reason: DeleteWorkspaceIneligible }
      | {
          kind: "ok"; member: { id: string; role: string; attendanceRole: string; joinedAt: Date }; role: string; attendanceRole: string
          inviterId: string; deleted: { id: string; name: string } | null
        }

    const outcome: Outcome = await prisma.$transaction(async (tx): Promise<Outcome> => {
      const rows = await tx.$queryRaw<LockedInvitation[]>`
        SELECT "id", "workspaceId", "inviteeId", "inviterId", "role", "attendanceRole", "status", "version", "expiresAt"
        FROM "WorkspaceInvitation" WHERE "id" = ${inv.id} AND "inviteeId" = ${userId} FOR UPDATE`
      const cur = rows[0]
      if (!cur) return { kind: "answered", status: "gone" }
      if (cur.status !== "PENDING") return { kind: "answered", status: String(cur.status).toLowerCase() }
      if (Number(cur.version) !== seen) return { kind: "changed", version: Number(cur.version) }
      if (isInvitationExpired(cur)) return { kind: "expired" }

      // The inviter must still be allowed to give that role now: a demoted or departed inviter's invitation dies.
      const inviterRows = await tx.$queryRaw<Array<{ role: string }>>`
        SELECT "role" FROM "WorkspaceMember" WHERE "userId" = ${cur.inviterId} AND "workspaceId" = ${cur.workspaceId} FOR SHARE`
      const inviterTier = workspaceTier(inviterRows[0]?.role)
      if (inviterTier < 3 || !canAssignWorkspaceRole(inviterTier, cur.role)) {
        await tx.workspaceInvitation.update({ where: { id: cur.id }, data: { status: "CANCELLED", respondedAt: new Date(), version: { increment: 1 } } })
        return { kind: "invalid" }
      }

      // Decided before anything is written: an ineligible workspace means no accept and no deletion.
      let toDelete: { id: string; name: string } | null = null
      if (deleteWorkspaceId) {
        const d = await lockDeletableWorkspace(tx, userId, deleteWorkspaceId, cur.workspaceId)
        if (!d.ok) return { kind: "ineligible", reason: d.reason }
        toDelete = d.workspace
      }

      await tx.workspaceInvitation.update({ where: { id: cur.id }, data: { status: "ACCEPTED", respondedAt: new Date(), version: { increment: 1 } } })
      const existing = await tx.workspaceMember.findUnique({
        where: { userId_workspaceId: { userId, workspaceId: cur.workspaceId } },
      })
      const member = existing ?? await tx.workspaceMember.create({
        data: { userId, workspaceId: cur.workspaceId, role: cur.role, attendanceRole: cur.attendanceRole },
      })
      if (toDelete) {
        // Exactly the one workspace the user named, still locked and still checked.
        const n = await tx.$executeRaw`DELETE FROM "Workspace" WHERE "id" = ${toDelete.id}`
        if (n !== 1) throw new Error(`workspace ${toDelete.id} vanished under lock`)
      }
      return { kind: "ok", member, role: cur.role, attendanceRole: cur.attendanceRole, inviterId: cur.inviterId, deleted: toDelete }
    })

    if (outcome.kind === "answered") return NextResponse.json({ error: "This invitation was already answered or cancelled", status: outcome.status }, { status: 409 })
    if (outcome.kind === "changed") return NextResponse.json(invitationChangedBody(outcome.version), { status: 409 })
    if (outcome.kind === "expired") return NextResponse.json({ error: "This invitation has expired. Ask for a new one.", status: "expired" }, { status: 410 })
    if (outcome.kind === "invalid") return NextResponse.json({ error: "This invitation is no longer valid. Ask for a new one.", status: "cancelled" }, { status: 409 })
    if (outcome.kind === "ineligible") {
      return NextResponse.json({ error: INELIGIBLE_MESSAGE[outcome.reason], code: "DELETE_WORKSPACE_NOT_ELIGIBLE", reason: outcome.reason }, { status: 409 })
    }

    // What the Control Room add did on join: the primary workspace puts everyone in its primary team.
    let joinedPrimaryTeam = false
    if (isPrimaryWorkspace(inv.workspace)) {
      try {
        const { team } = await ensureUserInPrimaryWorkspaceTeam(prisma, userId)
        await syncTeamMemberAccess(team.id, userId)
        joinedPrimaryTeam = true
      } catch (e) {
        console.error("[invitations] primary team join failed", e)
      }
    }

    // Into the project rooms of this workspace's projects they are (still) a member of.
    await syncUserRoomsSafe(userId, "workspace-invitation-accepted")

    logAudit({
      action: "create", entityType: "workspace_member", entityId: outcome.member.id, entityName: inv.workspace.name, userId, request: req,
      metadata: { invitationId: inv.id, inviterId: outcome.inviterId, role: outcome.role, attendanceRole: outcome.attendanceRole, workspaceId: inv.workspaceId, version: seen, ...(outcome.deleted ? { deletedWorkspace: outcome.deleted } : {}) },
    })

    return NextResponse.json({
      status: "accepted",
      workspaceId: inv.workspaceId,
      workspaceName: inv.workspace.name,
      member: { id: outcome.member.id, userId, role: outcome.member.role, attendanceRole: outcome.member.attendanceRole, joinedAt: outcome.member.joinedAt },
      deletedWorkspace: outcome.deleted,
      joinedPrimaryTeam,
    })
  } catch (error) {
    console.error("Error accepting workspace invitation:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
