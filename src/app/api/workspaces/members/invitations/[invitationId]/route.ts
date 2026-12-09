export const dynamic = "force-dynamic"

import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import prisma from "@/lib/prisma"
import { logAudit } from "@/lib/audit"
import { canAssignWorkspaceRole, workspaceTier } from "@/lib/workspace-invitations"

/**
 * DELETE /api/workspaces/members/invitations/[invitationId]: cancel a pending invitation. Allowed to whoever could
 * have sent it: tier >= 3 in THAT workspace and allowed to assign the invited role (the POST /api/workspaces/members
 * rule). Anyone else gets 404, the same as for an invitation that does not exist.
 */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ invitationId: string }> }) {
  try {
    const session = await auth()
    if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    const { invitationId } = await params

    const inv = await prisma.workspaceInvitation.findUnique({ where: { id: invitationId } })
    if (!inv) return NextResponse.json({ error: "Invitation not found" }, { status: 404 })
    const caller = await prisma.workspaceMember.findUnique({
      where: { userId_workspaceId: { userId: session.user.id, workspaceId: inv.workspaceId } },
      select: { role: true },
    })
    if (!caller) return NextResponse.json({ error: "Invitation not found" }, { status: 404 })
    const tier = workspaceTier(caller.role)
    if (tier < 3 || !canAssignWorkspaceRole(tier, inv.role)) {
      return NextResponse.json({ error: "Only One Above All / BoD at or above the invited role can cancel it" }, { status: 403 })
    }

    const done = await prisma.workspaceInvitation.updateMany({
      where: { id: inv.id, status: "PENDING" },
      data: { status: "CANCELLED", respondedAt: new Date() },
    })
    if (done.count !== 1) return NextResponse.json({ error: "This invitation was already answered or cancelled", status: inv.status.toLowerCase() }, { status: 409 })

    logAudit({ action: "delete", entityType: "workspace_invitation", entityId: inv.id, entityName: "cancelled", userId: session.user.id, request: req, metadata: { workspaceId: inv.workspaceId, inviteeId: inv.inviteeId, role: inv.role } })
    return NextResponse.json({ status: "cancelled" })
  } catch (error) {
    console.error("Error cancelling workspace invitation:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
