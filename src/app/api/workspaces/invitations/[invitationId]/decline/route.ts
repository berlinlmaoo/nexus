export const dynamic = "force-dynamic"

import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import prisma from "@/lib/prisma"
import { logAudit } from "@/lib/audit"
import { invitationChangedBody, parseInvitationVersion, VERSION_REQUIRED, type LockedInvitation } from "@/lib/workspace-invitations"

/**
 * POST /api/workspaces/invitations/[invitationId]/decline: the invitee says no (security fix, owner 9 Dec 2026).
 * Body: { version: number }, the version the invitee was shown; 409 INVITATION_CHANGED when it moved since. No
 * membership is made. Only the invitee can decline; anyone else gets 404.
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

    const inv = await prisma.workspaceInvitation.findUnique({ where: { id: invitationId } })
    if (!inv || inv.inviteeId !== userId) return NextResponse.json({ error: "Invitation not found" }, { status: 404 })
    const seen = parseInvitationVersion(body.version)
    if (seen == null) return NextResponse.json(VERSION_REQUIRED, { status: 400 })

    const outcome = await prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<LockedInvitation[]>`
        SELECT "id", "workspaceId", "inviteeId", "inviterId", "role", "attendanceRole", "status", "version", "expiresAt"
        FROM "WorkspaceInvitation" WHERE "id" = ${inv.id} AND "inviteeId" = ${userId} FOR UPDATE`
      const cur = rows[0]
      if (!cur) return { kind: "answered" as const, status: "gone" }
      if (cur.status !== "PENDING") return { kind: "answered" as const, status: String(cur.status).toLowerCase() }
      if (Number(cur.version) !== seen) return { kind: "changed" as const, version: Number(cur.version) }
      await tx.workspaceInvitation.update({ where: { id: cur.id }, data: { status: "DECLINED", respondedAt: new Date(), version: { increment: 1 } } })
      return { kind: "ok" as const }
    })
    if (outcome.kind === "answered") return NextResponse.json({ error: "This invitation was already answered or cancelled", status: outcome.status }, { status: 409 })
    if (outcome.kind === "changed") return NextResponse.json(invitationChangedBody(outcome.version), { status: 409 })

    logAudit({ action: "update", entityType: "workspace_invitation", entityId: inv.id, entityName: "declined", userId, request: req, metadata: { workspaceId: inv.workspaceId, inviterId: inv.inviterId, version: seen } })
    return NextResponse.json({ status: "declined" })
  } catch (error) {
    console.error("Error declining workspace invitation:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
