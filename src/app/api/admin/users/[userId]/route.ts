export const dynamic = "force-dynamic"

import { NextRequest, NextResponse } from "next/server"
import type { SystemRole } from "@/generated/prisma/client"
import prisma from "@/lib/prisma"
import { bi } from "@/lib/notification-text"
import { getAdminSessionContext } from "@/lib/admin-access"
import { directoryConfigured, getDirectoryAccount } from "@/lib/google-directory"
import { logAudit } from "@/lib/audit"
import { createInAppNotification } from "@/lib/notification-service"
import bcrypt from "bcryptjs"
import { getUserOrgRole, isBodPlus } from "@/lib/feed"
import { WORKSPACE_HIERARCHY } from "@/lib/rbac"
import type { WorkspaceRole } from "@/generated/prisma/client"
import { ORG_WORKSPACE_ID } from "@/lib/org"
import { invalidatePasswordResetOtps, revokeNonPasswordCredentials } from "@/lib/credential-revocation"

const SYSTEM_ROLES: SystemRole[] = ["ADMIN", "MEMBER"]

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ userId: string }> }
) {
  try {
    const { context } = await getAdminSessionContext()

    if (!context?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    if (!context.canAccessUserManagement) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    }

    const [user, workspaceMemberships, teamMemberships, projectMemberships, availableWorkspaces] =
      await prisma.$transaction([
        prisma.user.findUnique({
          where: { id: (await params).userId },
          select: {
            id: true,
            name: true,
            email: true,
            avatar: true,
            createdAt: true,
            updatedAt: true,
            // Offboarding (lib/offboarding.ts). Additive.
            deactivatedAt: true,
            formerMemberships: {
              select: { workspaceId: true, leftAt: true, reason: true, workspace: { select: { name: true } } },
              orderBy: { leftAt: "desc" },
            },
          },
        }),
        prisma.workspaceMember.findMany({
          where: { userId: (await params).userId },
          include: {
            workspace: {
              select: { id: true, name: true, slug: true },
            },
          },
          orderBy: [
            { workspace: { name: "asc" } },
            { joinedAt: "asc" },
          ],
        }),
        prisma.teamMember.findMany({
          where: { userId: (await params).userId },
          include: {
            team: {
              select: {
                id: true,
                name: true,
                color: true,
                workspaceId: true,
              },
            },
          },
          orderBy: { team: { name: "asc" } },
        }),
        prisma.projectMember.findMany({
          where: { userId: (await params).userId },
          include: {
            project: {
              select: {
                id: true,
                name: true,
                color: true,
                icon: true,
                status: true,
                workspaceId: true,
              },
            },
          },
          orderBy: { project: { name: "asc" } },
        }),
        prisma.workspace.findMany({
          select: { id: true, name: true, slug: true },
          orderBy: { name: "asc" },
        }),
      ])

    if (!user) {
      return NextResponse.json({ error: "User not found" }, { status: 404 })
    }

    const memberships = workspaceMemberships.map((membership) => ({
      id: membership.id,
      role: membership.role,
      joinedAt: membership.joinedAt,
      workspace: membership.workspace,
      teams: teamMemberships
        .filter((teamMembership) => teamMembership.team.workspaceId === membership.workspaceId)
        .map((teamMembership) => ({
          id: teamMembership.team.id,
          name: teamMembership.team.name,
          color: teamMembership.team.color,
          role: teamMembership.role,
        })),
      projects: projectMemberships
        .filter((projectMembership) => projectMembership.project.workspaceId === membership.workspaceId)
        .map((projectMembership) => ({
          id: projectMembership.project.id,
          name: projectMembership.project.name,
          color: projectMembership.project.color,
          icon: projectMembership.project.icon,
          status: projectMembership.project.status,
          role: projectMembership.role,
          source: projectMembership.source,
        })),
    }))

    const { formerMemberships, ...userFields } = user
    return NextResponse.json({
      user: {
        ...userFields,
        // The retired system flag's field, derived from the company role (16 Oct 2026).
        role: legacySystemRole(workspaceMemberships),
        formerMemberships: formerMemberships.map((f) => ({
          workspaceId: f.workspaceId,
          workspaceName: f.workspace.name,
          leftAt: f.leftAt,
          reason: f.reason,
        })),
        workspaceMemberships: memberships,
      },
      availableWorkspaces,
    })
  } catch (error) {
    console.error("Error fetching admin user detail:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}

export async function PATCH(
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
    const role = body.role as SystemRole | undefined
    // Penautan akun Google dikirim lewat endpoint yang sama, jadi `role` tidak lagi wajib —
    // tapi salah satu dari keduanya harus ada, kalau tidak PATCH kosong akan lolos diam-diam
    // dan memanggilnya terasa berhasil padahal tidak mengubah apa pun.
    const hasWorkspaceEmail = Object.prototype.hasOwnProperty.call(body, "googleWorkspaceEmail")

    // Identitas akun — nama, email login, sandi — hanya BoD ke atas.
    // `canAccessUserManagement` di atas masih meloloskan Manager; untuk peran dan tautan Google
    // itu memang cukup, untuk mengganti sandi orang tidak.
    const wantsName = typeof body.name === "string"
    const wantsEmail = typeof body.email === "string"
    const wantsPassword = typeof body.password === "string"
    const touchesAccount = wantsName || wantsEmail || wantsPassword
    if (touchesAccount) {
      const orgRole = await getUserOrgRole(session.user.id)
      if (!isBodPlus(orgRole)) {
        return NextResponse.json({ error: "Hanya BoD ke atas yang bisa mengubah nama, email, atau sandi akun." }, { status: 403 })
      }
    }

    if (role !== undefined && !SYSTEM_ROLES.includes(role)) {
      return NextResponse.json({ error: "Invalid system role" }, { status: 400 })
    }
    if (role === undefined && !hasWorkspaceEmail && !touchesAccount) {
      return NextResponse.json({ error: "Tidak ada yang diubah" }, { status: 400 })
    }

    const existing = await prisma.user.findUnique({
      where: { id: (await params).userId },
      select: { id: true, name: true, role: true, googleWorkspaceEmail: true },
    })

    if (!existing) {
      return NextResponse.json({ error: "User not found" }, { status: 404 })
    }

    // The system role (User.role ADMIN/MEMBER) is retired (16 Oct 2026): power comes from the workspace
    // role only, so nobody changes it any more. An unchanged value (an older client echoing it) passes.
    const echoedRole = role === undefined || role === existing.role
      || role === ((await getUserOrgRole(existing.id)) === "ONE_ABOVE_ALL" ? "ADMIN" : "MEMBER")
    if (!echoedRole) {
      return NextResponse.json({ error: "Peran sistem sudah tidak dipakai. Atur peran di workspace." }, { status: 403 })
    }
    // targetTierGuard (audit 28 Sep 2026). Nobody touches an account at or above their own company tier
    // (One Above All excepted), except their own — otherwise a BoD could reset an OAA's email and password
    // and sign in as them. The company's One Above All is changed only by themselves.
    const isSelf = existing.id === session.user.id
    if (!isSelf && (touchesAccount || hasWorkspaceEmail)) {
      const [callerRole, targetRole] = await Promise.all([getUserOrgRole(session.user.id), getUserOrgRole(existing.id)])
      if (targetRole === "ONE_ABOVE_ALL") {
        return NextResponse.json({ error: "Akun ini One Above All — hanya pemiliknya yang bisa mengubahnya." }, { status: 403 })
      }
      const callerTier = WORKSPACE_HIERARCHY[callerRole as WorkspaceRole] ?? 0
      const targetTier = WORKSPACE_HIERARCHY[targetRole as WorkspaceRole] ?? 0
      if (callerTier !== WORKSPACE_HIERARCHY.ONE_ABOVE_ALL && targetTier >= callerTier) {
        return NextResponse.json({ error: "Kamu tidak bisa mengubah akun orang yang setara atau di atas level kamu." }, { status: 403 })
      }
    }

    const data: {
      role?: SystemRole
      googleWorkspaceEmail?: string | null
      name?: string
      email?: string
      password?: string
      sessionVersion?: { increment: number }
    } = {}

    if (wantsName) {
      const name = String(body.name).trim()
      if (name.length < 2 || name.length > 80) return NextResponse.json({ error: "Nama 2–80 karakter." }, { status: 400 })
      data.name = name
    }
    if (wantsEmail) {
      const email = String(body.email).trim().toLowerCase()
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return NextResponse.json({ error: "Email tidak valid." }, { status: 400 })
      // Email adalah kunci login. Disebutkan SIAPA yang sudah memakainya, bukan galat unik database.
      const taken = await prisma.user.findFirst({ where: { email, id: { not: (await params).userId } }, select: { name: true } })
      if (taken) return NextResponse.json({ error: `${email} sudah dipakai ${taken.name ?? "akun lain"}.` }, { status: 409 })
      data.email = email
    }
    if (wantsPassword) {
      const pw = String(body.password)
      if (pw.length < 8) return NextResponse.json({ error: "Sandi minimal 8 karakter." }, { status: 400 })
      // Cost yang sama dengan pendaftaran. Sandi lama tidak diminta: ini BoD mengatur ulang
      // sandi orang lain, dan orang itu memang tidak ada di sini untuk mengetiknya.
      data.password = await bcrypt.hash(pw, 12)
      // Someone else set this password: every session of the account's owner ends (lib/session-version.ts),
      // as after a reset by email. Not when the caller sets their own here — that would sign them out.
      if ((await params).userId !== session.user.id) data.sessionVersion = { increment: 1 }
    }

    if (hasWorkspaceEmail) {
      const raw = body.googleWorkspaceEmail
      if (raw === null || raw === "") {
        data.googleWorkspaceEmail = null
      } else if (typeof raw !== "string") {
        return NextResponse.json({ error: "googleWorkspaceEmail harus teks atau null" }, { status: 400 })
      } else {
        const email = raw.trim().toLowerCase()
        // Alamatnya dibuktikan ADA di Google sebelum disimpan. Alamat yang salah ketik terlihat
        // persis sama dengan yang benar di database, dan baru ketahuan salah pada hari seseorang
        // mencoba mengirim surat ke sana.
        if (!directoryConfigured()) {
          return NextResponse.json(
            { error: "Google Workspace belum disambungkan, jadi akun tidak bisa diverifikasi." },
            { status: 409 },
          )
        }
        const account = await getDirectoryAccount(email)
        if (!account) {
          return NextResponse.json(
            { error: `Akun ${email} tidak ada di Google Workspace.` },
            { status: 404 },
          )
        }
        // Indeks uniknya parsial dan akan menolak ini juga, tapi pesannya akan berupa galat
        // database. Diperiksa di sini supaya jawabannya menyebut SIAPA yang sudah memakainya.
        const taken = await prisma.user.findFirst({
          where: { googleWorkspaceEmail: account.email, id: { not: existing.id } },
          select: { name: true },
        })
        if (taken) {
          return NextResponse.json(
            { error: `${account.email} sudah ditautkan ke ${taken.name}.` },
            { status: 409 },
          )
        }
        data.googleWorkspaceEmail = account.email
      }
    }

    const targetUserId = (await params).userId
    // A new password also revokes the credentials a session can create without it (MCP tokens,
    // OAuth codes, passkeys) and any reset code still outstanding, in the same transaction
    // (lib/credential-revocation.ts).
    const updated = await prisma.$transaction(async (tx) => {
      const before = wantsPassword ? await tx.user.findUnique({ where: { id: targetUserId }, select: { email: true } }) : null
      const u = await tx.user.update({
        where: { id: targetUserId },
        data,
        select: {
          id: true,
          name: true,
          email: true,
          avatar: true,
          googleWorkspaceEmail: true,
          createdAt: true,
          updatedAt: true,
        },
      })
      if (wantsPassword) {
        await revokeNonPasswordCredentials(tx, targetUserId)
        await invalidatePasswordResetOtps(tx, u.email)
        if (before && before.email !== u.email) await invalidatePasswordResetOtps(tx, before.email)
      }
      return u
    })

    await logAudit({
      action: "update",
      entityType: touchesAccount ? "admin_user_account" : "admin_user_role",
      entityId: (await params).userId,
      entityName: updated.email,
      userId: session.user.id,
      request,
      metadata: {
        previousGoogleWorkspaceEmail: existing.googleWorkspaceEmail,
        googleWorkspaceEmail: data.googleWorkspaceEmail,
        // Sandinya sendiri tidak pernah masuk audit — cukup fakta bahwa ia diganti.
        ...(wantsName ? { name: data.name } : {}),
        ...(wantsEmail ? { email: data.email } : {}),
        ...(wantsPassword ? { passwordReset: true } : {}),
      },
    })

    // Linking is done BY a BoD TO somebody else, who is not in the room. Tell them — otherwise the
    // first they hear of their company address is a calendar invite they cannot open.
    if (data.googleWorkspaceEmail && data.googleWorkspaceEmail !== existing.googleWorkspaceEmail) {
      await createInAppNotification({
        userId: updated.id,
        type: "google_workspace_linked",
        ...bi(
          ["Your Google Workspace account is linked", `${data.googleWorkspaceEmail} is now connected to your NEXUS account. Calendar, Meet and work email use this address.`],
          ["Akun Google Workspace kamu ditautkan", `${data.googleWorkspaceEmail} sekarang tersambung ke akun NEXUS kamu. Kalender, Meet, dan email kantor memakai alamat ini.`]
),
        link: "/settings",
        push: true,
      }).catch(() => null)
    }

    const orgMembership = await prisma.workspaceMember.findMany({
      where: { userId: updated.id, workspaceId: ORG_WORKSPACE_ID },
      select: { workspaceId: true, role: true },
    })
    return NextResponse.json({ user: { ...updated, role: legacySystemRole(orgMembership) } })
  } catch (error) {
    console.error("Error updating admin user role:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}

/** The value of the retired `role` field (User.role, 16 Oct 2026): "ADMIN" for the company's One Above All. */
function legacySystemRole(memberships: { workspaceId: string; role: WorkspaceRole }[]): SystemRole {
  return memberships.some((m) => m.workspaceId === ORG_WORKSPACE_ID && m.role === "ONE_ABOVE_ALL") ? "ADMIN" : "MEMBER"
}

const HAS_ATTENDANCE_DATA_MESSAGE = "Akun ini punya data absensi/pengajuan. Pakai Offboard supaya datanya tetap ada."

class AttendanceDataRace extends Error {}

/** Any attendance record or request of this person (the history a delete would cascade away). */
async function hasAttendanceData(
  db: Pick<typeof prisma, "attendanceRecord" | "attendanceRequest">,
  userId: string
): Promise<boolean> {
  const record = await db.attendanceRecord.findFirst({ where: { userId }, select: { id: true } })
  if (record) return true
  const request = await db.attendanceRequest.findFirst({ where: { userId }, select: { id: true } })
  return Boolean(request)
}

// Permanently delete a user account. Stricter than role edits: only an org BoD / One Above All may
// purge an account (plain Managers may NOT). Guards: can't delete yourself, can't delete the company's
// One Above All unless you're one too, can't delete the LAST One Above All, and the target must
// already be removed from every workspace (so an active staffer can't be nuked by
// accident — match the "remove from Members first, then delete the ghost" flow). SHARED/owned content
// the user created (tasks, attachments, portfolios, quests, workflow bundles, proof annotations,
// goals + their milestones/links, docs, team calendar events, room bookings) is REASSIGNED to the
// acting admin so nothing team-visible is lost; personal/ephemeral rows (status updates, pending
// invites, the target's own audit trail) are removed; everything else cascades via the schema's
// onDelete rules (note: the user's own comments cascade, which can remove threaded replies under them).
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ userId: string }> }
) {
  try {
    const { session, context } = await getAdminSessionContext()

    if (!context?.user || !session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    // BoD+ of the COMPANY workspace only — every sign-up is One Above All of a personal workspace.
    const canDelete = isBodPlus(context.orgRole)
    if (!canDelete) {
      return NextResponse.json({ error: "Forbidden — hanya BoD ke atas yang bisa hapus akun." }, { status: 403 })
    }

    const userId = (await params).userId
    const actorId = session.user.id

    if (userId === actorId) {
      return NextResponse.json({ error: "Gak bisa hapus akun kamu sendiri." }, { status: 400 })
    }

    const target = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        email: true,
        workspaceMembers: { select: { workspaceId: true, role: true, workspace: { select: { name: true } } } },
      },
    })

    if (!target) {
      return NextResponse.json({ error: "User not found" }, { status: 404 })
    }

    const targetIsOaa = target.workspaceMembers.some((m) => m.workspaceId === ORG_WORKSPACE_ID && m.role === "ONE_ABOVE_ALL")
    if (targetIsOaa && context.orgRole !== "ONE_ABOVE_ALL") {
      return NextResponse.json({ error: "Akun ini One Above All — cuma sesama One Above All yang bisa hapus." }, { status: 403 })
    }

    // Never delete the last One Above All — that would lock everyone out of user management permanently.
    if (targetIsOaa) {
      const otherOaas = await prisma.workspaceMember.count({
        where: { workspaceId: ORG_WORKSPACE_ID, role: "ONE_ABOVE_ALL", userId: { not: userId } },
      })
      if (otherOaas === 0) {
        return NextResponse.json({ error: "Gak bisa hapus One Above All terakhir — harus ada minimal satu." }, { status: 409 })
      }
    }

    // Attendance history is the company's record of someone who worked here (owner, 8 Oct 2026): it must
    // never go with a delete (the schema cascades it away). People who left are offboarded instead
    // (POST …/offboard), which keeps everything. Only accounts without any — test or mistaken sign-ups —
    // can still be deleted. Checked before membership so a member with history is pointed at Offboard.
    if (await hasAttendanceData(prisma, userId)) {
      return NextResponse.json(
        { error: HAS_ATTENDANCE_DATA_MESSAGE, code: "HAS_ATTENDANCE_DATA" },
        { status: 409 }
      )
    }

    if (target.workspaceMembers.length > 0) {
      const names = Array.from(new Set(target.workspaceMembers.map((m) => m.workspace.name)))
      // Human message in `error` so the client (which reads payload.error) shows it directly; keep a
      // machine `code` + `workspaces` for any programmatic handling.
      return NextResponse.json(
        {
          error: `Masih anggota workspace: ${names.join(", ")}. Hapus dari Members dulu baru bisa hapus akunnya.`,
          code: "still-member",
          workspaces: names,
        },
        { status: 409 }
      )
    }

    // Reassign owned content → actor; purge personal/ephemeral; then delete (rest cascades).
    // Sequential awaits (not Promise.all) — Prisma interactive transactions expect serial ops on the
    // tx client. Raised timeout so accounts with lots of authored rows don't trip the 5s default.
    const summary = await prisma.$transaction(
      async (tx) => {
        // Re-assert the zero-membership invariant inside the tx — guards against a concurrent re-add
        // between the check above and the delete (TOCTOU). Throw → whole tx rolls back, nothing deleted.
        const stillMember = await tx.workspaceMember.count({ where: { userId } })
        if (stillMember > 0) throw new Error("still-member-race")
        if (await hasAttendanceData(tx, userId)) throw new AttendanceDataRace()

        const tasks = await tx.task.updateMany({ where: { creatorId: userId }, data: { creatorId: actorId } })
        const attachments = await tx.attachment.updateMany({ where: { uploaderId: userId }, data: { uploaderId: actorId } })
        const portfolios = await tx.portfolio.updateMany({ where: { ownerId: userId }, data: { ownerId: actorId } })
        const bundles = await tx.workflowBundle.updateMany({ where: { createdById: userId }, data: { createdById: actorId } })
        const quests = await tx.quest.updateMany({ where: { createdById: userId }, data: { createdById: actorId } })
        const proofs = await tx.proofAnnotation.updateMany({ where: { userId }, data: { userId: actorId } })
        // Shared/team content with a required Cascade FK to the user — reassign so it survives the delete.
        const goals = await tx.goal.updateMany({ where: { ownerId: userId }, data: { ownerId: actorId } })
        const docs = await tx.doc.updateMany({ where: { authorId: userId }, data: { authorId: actorId } })
        const calendarEvents = await tx.teamCalendarEvent.updateMany({ where: { createdById: userId }, data: { createdById: actorId } })
        const roomBookings = await tx.roomBooking.updateMany({ where: { createdById: userId }, data: { createdById: actorId } })

        const statusUpdates = await tx.statusUpdate.deleteMany({ where: { authorId: userId } })
        const invites = await tx.inviteToken.deleteMany({ where: { inviterId: userId } })
        const audits = await tx.auditLog.deleteMany({ where: { userId } })
        await tx.user.delete({ where: { id: userId } })
        return {
          reassigned: {
            tasks: tasks.count,
            attachments: attachments.count,
            portfolios: portfolios.count,
            workflowBundles: bundles.count,
            quests: quests.count,
            proofAnnotations: proofs.count,
            goals: goals.count,
            docs: docs.count,
            calendarEvents: calendarEvents.count,
            roomBookings: roomBookings.count,
          },
          purged: { statusUpdates: statusUpdates.count, inviteTokens: invites.count, auditLogs: audits.count },
        }
      },
      { timeout: 30000, maxWait: 10000 }
    )

    await logAudit({
      action: "delete",
      entityType: "admin_user",
      entityId: userId,
      entityName: target.email,
      userId: actorId,
      request,
      metadata: { deletedName: target.name, ...summary },
    })

    return NextResponse.json({ ok: true, deletedUser: { id: target.id, name: target.name, email: target.email }, ...summary })
  } catch (error) {
    if (error instanceof AttendanceDataRace) {
      return NextResponse.json({ error: HAS_ATTENDANCE_DATA_MESSAGE, code: "HAS_ATTENDANCE_DATA" }, { status: 409 })
    }
    console.error("Error deleting admin user:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
