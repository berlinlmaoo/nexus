export const dynamic = "force-dynamic"

import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import prisma from "@/lib/prisma"
import { logAudit } from "@/lib/audit"

/**
 * POST /api/workspaces/invitations/[invitationId]/decline: the invitee says no (security fix, owner 9 Dec 2026).
 * Nothing else changes; no membership is made. Only the invitee can decline; anyone else gets 404.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ invitationId: string }> }) {
  try {
    const session = await auth()
    if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    const userId = session.user.id
    const { invitationId } = await params

    const inv = await prisma.workspaceInvitation.findUnique({ where: { id: invitationId } })
    if (!inv || inv.inviteeId !== userId) return NextResponse.json({ error: "Invitation not found" }, { status: 404 })

    const done = await prisma.workspaceInvitation.updateMany({
      where: { id: inv.id, inviteeId: userId, status: "PENDING" },
      data: { status: "DECLINED", respondedAt: new Date() },
    })
    if (done.count !== 1) return NextResponse.json({ error: "This invitation was already answered or cancelled", status: inv.status.toLowerCase() }, { status: 409 })

    logAudit({ action: "update", entityType: "workspace_invitation", entityId: inv.id, entityName: "declined", userId, request: req, metadata: { workspaceId: inv.workspaceId, inviterId: inv.inviterId } })
    return NextResponse.json({ status: "declined" })
  } catch (error) {
    console.error("Error declining workspace invitation:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
