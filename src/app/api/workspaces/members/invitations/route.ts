export const dynamic = "force-dynamic"

import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import prisma from "@/lib/prisma"
import { adminView, workspaceTier } from "@/lib/workspace-invitations"

/**
 * GET /api/workspaces/members/invitations?workspaceId=: the workspace's pending invitations, for the people who may
 * invite (tier >= 3: BoD / One Above All, the same rule as POST /api/workspaces/members). Expired ones are included
 * with `expired: true` so the admin can re-invite. Shows name, email, avatar, role, inviter and dates only.
 */
export async function GET(req: NextRequest) {
  try {
    const session = await auth()
    if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    const requestedWorkspaceId = req.nextUrl.searchParams.get("workspaceId") || undefined

    // Same workspace resolution as GET/POST /api/workspaces/members: the given one, else the oldest membership.
    const member = await prisma.workspaceMember.findFirst({
      where: { userId: session.user.id, ...(requestedWorkspaceId ? { workspaceId: requestedWorkspaceId } : {}) },
      orderBy: { joinedAt: "asc" },
      select: { workspaceId: true, role: true },
    })
    if (!member) return NextResponse.json({ error: "No workspace found" }, { status: 404 })
    if (workspaceTier(member.role) < 3) return NextResponse.json({ error: "Only One Above All / BoD can see invitations" }, { status: 403 })

    const rows = await prisma.workspaceInvitation.findMany({
      where: { workspaceId: member.workspaceId, status: "PENDING" },
      include: {
        invitee: { select: { id: true, name: true, email: true, avatar: true } },
        inviter: { select: { id: true, name: true, avatar: true } },
      },
      orderBy: { createdAt: "desc" },
    })
    const now = new Date()
    return NextResponse.json({ workspaceId: member.workspaceId, invitations: rows.map((r) => adminView(r, now)) })
  } catch (error) {
    console.error("Error listing workspace invitations (admin):", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
