export const dynamic = "force-dynamic"

import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import prisma from "@/lib/prisma"
import { logAudit } from "@/lib/audit"
import { syncUserRoomsSafe } from "@/lib/chat-membership"
import { ensureUserInPrimaryWorkspaceTeam, isPrimaryWorkspace } from "@/lib/primary-team"
import { syncTeamMemberAccess } from "@/lib/team-sync"
import {
  absorbPersonalWorkspaces, canAssignWorkspaceRole, invitationChangedBody, isInvitationExpired, parseInvitationVersion,
  VERSION_REQUIRED, workspaceTier, type LockedInvitation,
} from "@/lib/workspace-invitations"

/**
 * POST /api/workspaces/invitations/[invitationId]/accept: the invitee joins (security fix, owner 9 Dec 2026).
 * Body: { version: number, absorbPersonalWorkspace?: boolean }. `version` is the one the invitee was shown (from
 * GET /api/workspaces/invitations); a re-invite since then bumps it and the accept is refused with 409
 * INVITATION_CHANGED, so nobody accepts a role they never saw. absorbPersonalWorkspace is the invitee's OWN choice
 * (see absorbPersonalWorkspaces). Only the invitee can accept; anyone else gets 404, the same as for an invitation
 * that does not exist, so ids cannot be probed.
 *
 * Everything that decides the outcome is read inside one transaction under row locks: the invitation (FOR UPDATE,
 * so a concurrent re-invite/cancel waits) and the inviter's membership (FOR SHARE, so a concurrent demotion waits).
 * The role written is the role of the version the invitee accepted.
 */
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
    const absorbRequested = body.absorbPersonalWorkspace === true

    const inv = await prisma.workspaceInvitation.findUnique({
      where: { id: invitationId },
      include: { workspace: { select: { id: true, name: true, slug: true } } },
    })
    if (!inv || inv.inviteeId !== userId) return NextResponse.json({ error: "Invitation not found" }, { status: 404 })
    const seen = parseInvitationVersion(body.version)
    if (seen == null) return NextResponse.json(VERSION_REQUIRED, { status: 400 })

    type Outcome =
      | { kind: "answered"; status: string }
      | { kind: "changed"; version: number }
      | { kind: "expired" }
      | { kind: "invalid" }
      | { kind: "ok"; member: { id: string; role: string; attendanceRole: string; joinedAt: Date }; role: string; attendanceRole: string; inviterId: string }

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

      await tx.workspaceInvitation.update({ where: { id: cur.id }, data: { status: "ACCEPTED", respondedAt: new Date(), version: { increment: 1 } } })
      const existing = await tx.workspaceMember.findUnique({
        where: { userId_workspaceId: { userId, workspaceId: cur.workspaceId } },
      })
      const member = existing ?? await tx.workspaceMember.create({
        data: { userId, workspaceId: cur.workspaceId, role: cur.role, attendanceRole: cur.attendanceRole },
      })
      return { kind: "ok", member, role: cur.role, attendanceRole: cur.attendanceRole, inviterId: cur.inviterId }
    })

    if (outcome.kind === "answered") return NextResponse.json({ error: "This invitation was already answered or cancelled", status: outcome.status }, { status: 409 })
    if (outcome.kind === "changed") return NextResponse.json(invitationChangedBody(outcome.version), { status: 409 })
    if (outcome.kind === "expired") return NextResponse.json({ error: "This invitation has expired. Ask for a new one.", status: "expired" }, { status: 410 })
    if (outcome.kind === "invalid") return NextResponse.json({ error: "This invitation is no longer valid. Ask for a new one.", status: "cancelled" }, { status: 409 })

    const { absorbed, kept } = absorbRequested
      ? await absorbPersonalWorkspaces(userId, inv.workspaceId)
      : { absorbed: [] as string[], kept: [] as string[] }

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
      metadata: { invitationId: inv.id, inviterId: outcome.inviterId, role: outcome.role, attendanceRole: outcome.attendanceRole, workspaceId: inv.workspaceId, version: seen, ...(absorbed.length ? { absorbedWorkspaces: absorbed } : {}), ...(kept.length ? { keptWorkspaces: kept } : {}) },
    })

    return NextResponse.json({
      status: "accepted",
      workspaceId: inv.workspaceId,
      workspaceName: inv.workspace.name,
      member: { id: outcome.member.id, userId, role: outcome.member.role, attendanceRole: outcome.member.attendanceRole, joinedAt: outcome.member.joinedAt },
      absorbed,
      kept,
      joinedPrimaryTeam,
    })
  } catch (error) {
    console.error("Error accepting workspace invitation:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
