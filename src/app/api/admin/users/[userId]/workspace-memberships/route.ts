export const dynamic = "force-dynamic"

import { NextRequest, NextResponse } from "next/server"
import type { WorkspaceRole } from "@/generated/prisma/client"
import prisma from "@/lib/prisma"
import { getAdminSessionContext } from "@/lib/admin-access"
import { membershipChangeError } from "@/lib/org"
import { checkRateLimitByKey, rateLimitResponse } from "@/lib/rate-limit"
import { INVITE_RATE_LIMIT, inviteExistingAccount } from "@/lib/workspace-invitations"

const WORKSPACE_ROLES: WorkspaceRole[] = ["BOD", "MANAGER", "STAFF"]

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ userId: string }> }
) {
  try {
    const { session, context } = await getAdminSessionContext()

    if (!context?.user || !session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    if (!context.canAccessUserManagement) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    }

    const body = await request.json()
    const workspaceId = typeof body.workspaceId === "string" ? body.workspaceId : ""
    const role = body.role as WorkspaceRole | undefined

    if (!workspaceId) {
      return NextResponse.json({ error: "workspaceId is required" }, { status: 400 })
    }

    if (!role || !WORKSPACE_ROLES.includes(role)) {
      return NextResponse.json({ error: "Invalid workspace role" }, { status: 400 })
    }

    const [user, workspace, existing] = await prisma.$transaction([
      prisma.user.findUnique({
        where: { id: (await params).userId },
        select: { id: true, email: true, name: true },
      }),
      prisma.workspace.findUnique({
        where: { id: workspaceId },
        select: { id: true, name: true, slug: true },
      }),
      prisma.workspaceMember.findUnique({
        where: {
          userId_workspaceId: {
            userId: (await params).userId,
            workspaceId,
          },
        },
        select: { id: true },
      }),
    ])

    if (!user) {
      return NextResponse.json({ error: "User not found" }, { status: 404 })
    }

    if (!workspace) {
      return NextResponse.json({ error: "Workspace not found" }, { status: 404 })
    }

    if (existing) {
      return NextResponse.json({ error: "User is already a member of this workspace" }, { status: 409 })
    }

    // Company-wide user management does not reach other workspaces: the caller must be BoD+ in the
    // workspace being joined, and may only grant a role below their own there.
    const denied = await membershipChangeError(session.user.id, workspaceId, {
      targetUserId: user.id,
      newRole: role,
    })
    if (denied) {
      return NextResponse.json({ error: denied }, { status: 403 })
    }

    // Owner rule (Berlin, 9 Dec 2026): adding an EXISTING account to a workspace always needs that account's
    // consent, admins included. Control Room used to create the membership here directly; it now sends the same
    // pending invitation as POST /api/workspaces/members, and the person joins (and, in the primary workspace,
    // its primary team) when they accept: POST /api/workspaces/invitations/[id]/accept.
    const rl = checkRateLimitByKey("workspace-invite", session.user.id, INVITE_RATE_LIMIT)
    if (!rl.allowed) return rateLimitResponse(rl.resetAt)

    const { invitation, emailSent } = await inviteExistingAccount({
      workspace: { id: workspace.id, name: workspace.name },
      invitee: { id: user.id, name: user.name, email: user.email },
      inviterId: session.user.id,
      role,
      request,
      via: "control-room",
    })

    // 201 as before. `membership` is null because nobody joined yet; `status: "pending"` and `invitation` say so.
    return NextResponse.json({
      status: "pending",
      membership: null,
      invitation: {
        id: invitation.id,
        version: invitation.version,
        status: invitation.status,
        role: invitation.role,
        workspace: { id: workspace.id, name: workspace.name, slug: workspace.slug },
        createdAt: invitation.createdAt,
        expiresAt: invitation.expiresAt,
      },
      autoJoinedPrimaryTeam: false,
      emailSent,
    }, { status: 201 })
  } catch (error) {
    console.error("Error creating admin workspace membership:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
