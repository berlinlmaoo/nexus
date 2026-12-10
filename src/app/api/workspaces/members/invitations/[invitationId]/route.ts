export const dynamic = "force-dynamic"

import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import prisma from "@/lib/prisma"
import { logAudit } from "@/lib/audit"
import {
  canAssignWorkspaceRole, invitationChangedBody, parseInvitationVersion, VERSION_REQUIRED, workspaceTier, type LockedInvitation,
} from "@/lib/workspace-invitations"

/**
 * DELETE /api/workspaces/members/invitations/[invitationId]?version=N: cancel a pending invitation. Allowed to whoever
 * could have sent it: tier >= 3 in THAT workspace and allowed to assign the invited role (the POST
 * /api/workspaces/members rule). `version` is the one the admin was shown (GET /api/workspaces/members/invitations);
 * 409 INVITATION_CHANGED when it moved since. Outsiders get 404, the same as for an invitation that does not exist.
 * The caller's rights and the invited role are read inside the transaction, under row locks.
 */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ invitationId: string }> }) {
  try {
    const session = await auth()
    if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    const callerId = session.user.id
    const { invitationId } = await params

    const inv = await prisma.workspaceInvitation.findUnique({ where: { id: invitationId } })
    if (!inv) return NextResponse.json({ error: "Invitation not found" }, { status: 404 })
    const isMember = await prisma.workspaceMember.findUnique({
      where: { userId_workspaceId: { userId: callerId, workspaceId: inv.workspaceId } },
      select: { role: true },
    })
    if (!isMember) return NextResponse.json({ error: "Invitation not found" }, { status: 404 })
    const seen = parseInvitationVersion(req.nextUrl.searchParams.get("version"))
    if (seen == null) return NextResponse.json(VERSION_REQUIRED, { status: 400 })

    const outcome = await prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<LockedInvitation[]>`
        SELECT "id", "workspaceId", "inviteeId", "inviterId", "role", "attendanceRole", "status", "version", "expiresAt"
        FROM "WorkspaceInvitation" WHERE "id" = ${inv.id} FOR UPDATE`
      const cur = rows[0]
      if (!cur) return { kind: "answered" as const, status: "gone" }
      const callerRows = await tx.$queryRaw<Array<{ role: string }>>`
        SELECT "role" FROM "WorkspaceMember" WHERE "userId" = ${callerId} AND "workspaceId" = ${cur.workspaceId} FOR SHARE`
      const tier = workspaceTier(callerRows[0]?.role)
      if (tier < 3 || !canAssignWorkspaceRole(tier, cur.role)) return { kind: "forbidden" as const }
      if (cur.status !== "PENDING") return { kind: "answered" as const, status: String(cur.status).toLowerCase() }
      if (Number(cur.version) !== seen) return { kind: "changed" as const, version: Number(cur.version) }
      await tx.workspaceInvitation.update({ where: { id: cur.id }, data: { status: "CANCELLED", respondedAt: new Date(), version: { increment: 1 } } })
      return { kind: "ok" as const, role: cur.role, inviteeId: cur.inviteeId }
    })
    if (outcome.kind === "forbidden") return NextResponse.json({ error: "Only One Above All / BoD at or above the invited role can cancel it" }, { status: 403 })
    if (outcome.kind === "answered") return NextResponse.json({ error: "This invitation was already answered or cancelled", status: outcome.status }, { status: 409 })
    if (outcome.kind === "changed") return NextResponse.json(invitationChangedBody(outcome.version), { status: 409 })

    logAudit({ action: "delete", entityType: "workspace_invitation", entityId: inv.id, entityName: "cancelled", userId: callerId, request: req, metadata: { workspaceId: inv.workspaceId, inviteeId: outcome.inviteeId, role: outcome.role, version: seen } })
    return NextResponse.json({ status: "cancelled" })
  } catch (error) {
    console.error("Error cancelling workspace invitation:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
