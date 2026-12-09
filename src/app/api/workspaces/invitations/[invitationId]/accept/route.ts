export const dynamic = "force-dynamic"

import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import prisma from "@/lib/prisma"
import { logAudit } from "@/lib/audit"
import { syncUserRoomsSafe } from "@/lib/chat-membership"
import { absorbPersonalWorkspaces, canAssignWorkspaceRole, isInvitationExpired, workspaceTier } from "@/lib/workspace-invitations"

/**
 * POST /api/workspaces/invitations/[invitationId]/accept: the invitee joins (security fix, owner 9 Dec 2026).
 * Body (optional): { absorbPersonalWorkspace?: boolean }, the invitee's OWN choice to leave an empty personal
 * workspace behind (see absorbPersonalWorkspaces). Only the invitee can accept; anyone else gets 404, the same as
 * for an invitation that does not exist, so ids cannot be probed.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ invitationId: string }> }) {
  try {
    const session = await auth()
    if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    const userId = session.user.id
    const { invitationId } = await params

    let absorbRequested = false
    try {
      const body = await req.json()
      absorbRequested = body?.absorbPersonalWorkspace === true
    } catch {
      // No body: accept without absorbing anything.
    }

    const inv = await prisma.workspaceInvitation.findUnique({
      where: { id: invitationId },
      include: { workspace: { select: { id: true, name: true } } },
    })
    if (!inv || inv.inviteeId !== userId) return NextResponse.json({ error: "Invitation not found" }, { status: 404 })
    if (inv.status !== "PENDING") return NextResponse.json({ error: "This invitation was already answered or cancelled", status: inv.status.toLowerCase() }, { status: 409 })
    if (isInvitationExpired(inv)) return NextResponse.json({ error: "This invitation has expired. Ask for a new one." }, { status: 410 })

    // The inviter must still be allowed to give that role today: a demoted or departed inviter's invitation dies.
    const inviterMember = await prisma.workspaceMember.findUnique({
      where: { userId_workspaceId: { userId: inv.inviterId, workspaceId: inv.workspaceId } },
      select: { role: true },
    })
    const inviterTier = workspaceTier(inviterMember?.role)
    if (inviterTier < 3 || !canAssignWorkspaceRole(inviterTier, inv.role)) {
      await prisma.workspaceInvitation.updateMany({ where: { id: inv.id, status: "PENDING" }, data: { status: "CANCELLED", respondedAt: new Date() } })
      return NextResponse.json({ error: "This invitation is no longer valid. Ask for a new one." }, { status: 409 })
    }

    const result = await prisma.$transaction(async (tx) => {
      // Claim it: of two concurrent accepts (or an accept racing a cancel) exactly one moves it out of PENDING.
      const claimed = await tx.workspaceInvitation.updateMany({
        where: { id: inv.id, inviteeId: userId, status: "PENDING", expiresAt: { gt: new Date() } },
        data: { status: "ACCEPTED", respondedAt: new Date() },
      })
      if (claimed.count !== 1) return null
      const existing = await tx.workspaceMember.findUnique({
        where: { userId_workspaceId: { userId, workspaceId: inv.workspaceId } },
      })
      if (existing) return { member: existing, created: false }
      const member = await tx.workspaceMember.create({
        data: { userId, workspaceId: inv.workspaceId, role: inv.role, attendanceRole: inv.attendanceRole },
      })
      return { member, created: true }
    })
    if (!result) return NextResponse.json({ error: "This invitation was already answered or cancelled" }, { status: 409 })

    const { absorbed, kept } = absorbRequested
      ? await absorbPersonalWorkspaces(userId, inv.workspaceId)
      : { absorbed: [] as string[], kept: [] as string[] }

    // Into the project rooms of this workspace's projects they are (still) a member of.
    await syncUserRoomsSafe(userId, "workspace-invitation-accepted")

    logAudit({
      action: "create", entityType: "workspace_member", entityId: result.member.id, entityName: inv.workspace.name, userId, request: req,
      metadata: { invitationId: inv.id, inviterId: inv.inviterId, role: inv.role, attendanceRole: inv.attendanceRole, workspaceId: inv.workspaceId, ...(absorbed.length ? { absorbedWorkspaces: absorbed } : {}), ...(kept.length ? { keptWorkspaces: kept } : {}) },
    })

    return NextResponse.json({
      status: "accepted",
      workspaceId: inv.workspaceId,
      workspaceName: inv.workspace.name,
      member: { id: result.member.id, userId, role: result.member.role, attendanceRole: result.member.attendanceRole, joinedAt: result.member.joinedAt },
      absorbed,
      kept,
    })
  } catch (error) {
    console.error("Error accepting workspace invitation:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
