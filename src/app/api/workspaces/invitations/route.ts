export const dynamic = "force-dynamic"

import { NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import prisma from "@/lib/prisma"
import { deletableWorkspacesOf, inviteeView } from "@/lib/workspace-invitations"

/**
 * GET /api/workspaces/invitations: the caller's OWN pending invitations to join a workspace (security fix, owner
 * 9 Dec 2026). Expired ones are left out; they can no longer be accepted. Only ever the session user's rows.
 * Each carries `version` (send it back with accept/decline) and `deletableWorkspaces: [{ id, name }]`, the
 * workspaces the accept screen may offer to delete; the one the user agrees to is sent as `deleteWorkspaceId`.
 */
export async function GET() {
  try {
    const session = await auth()
    if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

    const rows = await prisma.workspaceInvitation.findMany({
      where: { inviteeId: session.user.id, status: "PENDING", expiresAt: { gt: new Date() } },
      include: {
        workspace: { select: { id: true, name: true } },
        inviter: { select: { id: true, name: true, avatar: true } },
      },
      orderBy: { createdAt: "desc" },
    })
    const deletable = rows.length > 0 ? await deletableWorkspacesOf(session.user.id) : []
    return NextResponse.json({ invitations: rows.map((r) => inviteeView(deletable, r)) })
  } catch (error) {
    console.error("Error listing workspace invitations:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
