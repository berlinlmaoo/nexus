export const dynamic = "force-dynamic"

import { NextRequest, NextResponse } from 'next/server'
import { orgRoleOf } from '@/lib/org'
import { auth } from '@/lib/auth'
import prisma from '@/lib/prisma'
import { SYSTEM_USER_EMAILS } from '@/lib/system-users'
import bcrypt from 'bcryptjs'
import { logAudit } from '@/lib/audit'
import { canWriteGlobalAccount } from '@/lib/org'
import { auditDiff } from '@/lib/audit-describe'
import { WORKSPACE_HIERARCHY } from '@/lib/rbac'
import { isLikelyPhoneNumber, normalizeIndonesianPhoneNumber } from '@/lib/phone-number'
import { Prisma } from '@/generated/prisma/client'
import { canonicalEmail } from '@/lib/email-auth'
import { sendEmail, workspaceInvitationEmail, workspaceInviteNewUserEmail } from '@/lib/email'
import { notifyWorkspaceInvitation } from '@/lib/notification-service'
import { checkRateLimitByKey, rateLimitResponse } from '@/lib/rate-limit'
import { INVITE_RATE_LIMIT, invitationExpiresAt } from '@/lib/workspace-invitations'
import type { WorkspaceRole } from '@/generated/prisma/client'
import { syncUserRoomsSafe } from '@/lib/chat-membership'
import { pipelineFlags } from '@/lib/pipeline-access'
import { hasLegalAccess } from '@/lib/legal/access'
import { personalScope } from '@/lib/personal-visibility'

// Caller's tier in the workspace. Used to gate who can assign which role.
function callerTier(role: string | null | undefined) {
  return WORKSPACE_HIERARCHY[role as WorkspaceRole] ?? 0
}
// You can assign a role strictly below your tier; One Above All (4) can assign any (incl One Above All/BoD).
function canAssign(tier: number, targetRole: string) {
  return tier === 4 || tier > (WORKSPACE_HIERARCHY[targetRole as WorkspaceRole] ?? 99)
}
const ASSIGNABLE_ROLES = ['ONE_ABOVE_ALL', 'BOD', 'MANAGER', 'STAFF']

async function canManageTeamInWorkspace(userId: string, workspaceId: string, teamId?: string) {
  if (!teamId) return false

  const team = await prisma.team.findUnique({
    where: { id: teamId },
    select: {
      workspaceId: true,
      members: {
        where: { userId },
        select: { id: true },
      },
    },
  })

  return Boolean(team && team.workspaceId === workspaceId && team.members.length > 0)
}

async function getWorkspaceAndRole(userId: string, workspaceId?: string) {
  const member = await prisma.workspaceMember.findFirst({
    where: {
      userId,
      ...(workspaceId ? { workspaceId } : {}),
    },
    include: { workspace: true },
    orderBy: { joinedAt: 'asc' },
  })
  return member
}

export async function GET(req: NextRequest) {
  try {
    const session = await auth()
    if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const requestedWorkspaceId = req.nextUrl.searchParams.get('workspaceId') || undefined
    const includeRegistered = req.nextUrl.searchParams.get('includeRegistered') === '1'
    const teamId = req.nextUrl.searchParams.get('teamId') || undefined

    const member = await getWorkspaceAndRole(session.user.id, requestedWorkspaceId)
    if (!member) return NextResponse.json({ error: 'No workspace found' }, { status: 404 })
    // Reading a colleague's personal phone number is gated at the same tier that is allowed to WRITE
    // it (see PATCH: tier >= 3 = BoD / One Above All). It is a personal mobile, not a
    // work contact detail, and no screen below that tier displays it.
    const canSeePhoneNumbers = callerTier(member.role) >= 3

    const pipeline = await pipelineFlags(session.user.id)
    const canAccessLegal = await hasLegalAccess(session.user.id)
    // Personal attendance data (shift, per-day shift, rest days, Flexi / no-geofence, approver) only for
    // yourself and the people below you in the approval chain; BoD / One Above All see all
    // (owner decision 13 Oct 2026, lib/personal-visibility.ts). Hidden rows keep every key with a neutral
    // value plus `personalHidden: true`, so the released apps decode them as before.
    const personal = await personalScope(session.user.id, member.workspaceId)

    const members = await prisma.workspaceMember.findMany({
      where: { workspaceId: member.workspaceId },
      include: {
        user: { select: { id: true, name: true, email: true, avatar: true, phoneNumber: true, googleWorkspaceEmail: true } },
        approver: { select: { id: true, name: true, avatar: true } },
      },
      orderBy: { joinedAt: 'asc' },
    })

    const payload: {
      workspaceId: string
      workspaceName: string
      role: string
      /** Member of the company workspace: Z Vault, the NAS and Threads are shown only then. */
      isCompany: boolean
      /** May pick "Pipeline Dashboard" in New project: a member of the board, or anyone of the company
       *  while there is none yet (lib/pipeline-access.ts pipelineFlags, owner 9 Oct 2026 evening). */
      canAccessPipeline: boolean
      /** The company's Pipeline board when this person is a member of it — draws the "Pipeline" nav
       *  entry; null for everyone else (they reach it only through the project list, if their role can). */
      pipelineProjectId: string | null
      /** Draws the "Legal" nav entry: invited to Legal, or its owner (lib/legal/access.ts). The server
       *  refuses every /api/legal route for everyone else, so this only hides what would fail anyway. */
      canAccessLegal: boolean
      members: Array<{
        id: string
        userId: string
        name: string
        email: string
        avatar: string | null
        phoneNumber?: string | null
        /** Akun Google Workspace yang ditautkan BoD. null = belum ditautkan, yang normal:
         *  tidak semua orang di NEXUS punya email kantor. */
        googleWorkspaceEmail: string | null
        role: string
        /** "Staff Management": a STAFF member who sees everyone's attendance, read only (27 Oct 2026). */
        attendanceViewAll: boolean
        attendanceRole: string
        attendanceShiftStartTime: string | null
        attendanceShiftEndTime: string | null
        attendanceShiftByDay: unknown
        flexiTimeEnabled: boolean
        noGeofenceMode: boolean
        /** Atasan langsung di Bagan Approval. null = belum ditaruh (request-nya jatuh ke BoD). */
        approverId: string | null
        approver: { id: string; name: string | null; avatar: string | null } | null
        joinedAt: Date
        /** True when the personal attendance fields above were withheld from this viewer (neutral values). */
        personalHidden?: boolean
      }>
      availableUsers?: Array<{
        id: string
        name: string
        email: string
        avatar: string | null
      }>
    } = {
      workspaceId: member.workspaceId,
      workspaceName: member.workspace.name,
      role: member.role,
      isCompany: (await orgRoleOf(session.user.id)) != null,
      canAccessPipeline: pipeline.canAccessPipeline,
      pipelineProjectId: pipeline.pipelineProjectId,
      canAccessLegal,
      members: members.map(m => ({
        id: m.id,
        userId: m.user.id,
        name: m.user.name,
        email: m.user.email,
        avatar: m.user.avatar,
        // Omitted entirely rather than nulled, so a hidden number is indistinguishable from an unset
        // one. Your own number always comes back — it is yours, and the profile screen shows it.
        ...(canSeePhoneNumbers || m.user.id === session.user.id ? { phoneNumber: m.user.phoneNumber } : {}),
        // Tidak disembunyikan seperti nomor telepon: alamat email kantor adalah identitas kerja
        // yang memang dipakai orang untuk saling menyurati, bukan data pribadi.
        googleWorkspaceEmail: m.user.googleWorkspaceEmail,
        role: m.role,
        // An access level like the role itself, so shown to everyone who sees the role.
        attendanceViewAll: m.role === "STAFF" && m.attendanceViewAll === true,
        joinedAt: m.joinedAt,
        ...(personal.canSee(m.user.id)
          ? {
              attendanceRole: m.attendanceRole,
              attendanceShiftStartTime: m.attendanceShiftStartTime,
              attendanceShiftEndTime: m.attendanceShiftEndTime,
              attendanceShiftByDay: m.attendanceShiftByDay ?? null,
              flexiTimeEnabled: m.flexiTimeEnabled,
              noGeofenceMode: m.noGeofenceMode,
              restDays: m.restDays ?? [],
              approverId: m.approverId,
              approver: m.approver,
            }
          : {
              attendanceRole: "NONE",
              attendanceShiftStartTime: null,
              attendanceShiftEndTime: null,
              attendanceShiftByDay: null,
              flexiTimeEnabled: false,
              noGeofenceMode: false,
              restDays: [] as number[],
              approverId: null,
              approver: null,
              personalHidden: true,
            }),
      })),
    }

    const canSeeRegistered =
      member.role === 'BOD' ||
      member.role === 'MANAGER' || member.role === 'ONE_ABOVE_ALL' ||
      await canManageTeamInWorkspace(session.user.id, member.workspaceId, teamId)

    if (includeRegistered && canSeeRegistered) {
      const availableUsers = await prisma.user.findMany({
        where: {
          // GIDEON and Automation exist to sign what they write, not to be invited anywhere. Without
          // this they show up as invitable people, because this is the one query that reads User
          // directly rather than through a membership table.
          email: { notIn: SYSTEM_USER_EMAILS },
          NOT: {
            workspaceMembers: {
              some: { workspaceId: member.workspaceId },
            },
          },
        },
        select: {
          id: true,
          name: true,
          email: true,
          avatar: true,
        },
        orderBy: { createdAt: 'desc' },
      })

      payload.availableUsers = availableUsers
    }

    return NextResponse.json(payload)
  } catch (error) {
    console.error("Error fetching workspace members:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = await auth()
    if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { email, role = 'STAFF', attendanceRole = 'NONE', workspaceId, absorbPersonalWorkspace = false } = await req.json()

    const currentMember = await getWorkspaceAndRole(session.user.id, workspaceId)
    if (!currentMember) return NextResponse.json({ error: 'No workspace found' }, { status: 404 })
    const tier = callerTier(currentMember.role)
    if (tier < 3) {
      return NextResponse.json({ error: 'Only One Above All / BoD can invite members' }, { status: 403 })
    }
    if (!ASSIGNABLE_ROLES.includes(role)) {
      return NextResponse.json({ error: 'Invalid role' }, { status: 400 })
    }
    if (!canAssign(tier, role)) {
      return NextResponse.json({ error: 'Kamu tidak bisa memberikan role itu (di atas level kamu).' }, { status: 403 })
    }
    const effectiveRole = role

    if (typeof email !== 'string' || !email.trim()) return NextResponse.json({ error: 'Email is required' }, { status: 400 })

    // Same normalisation sign-up uses (register/route.ts). Without it "Budi@Patsgroup.id" missed the
    // existing "budi@patsgroup.id" and created a second, unreachable account.
    const inviteEmail = canonicalEmail(email)
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inviteEmail)) {
      return NextResponse.json({ error: 'Enter a valid email address' }, { status: 400 })
    }

    // Per inviter, across every workspace: an invitation now notifies and emails someone, so it must not be a way
    // to spam every account on the server.
    const rl = checkRateLimitByKey('workspace-invite', session.user.id, INVITE_RATE_LIMIT)
    if (!rl.allowed) return rateLimitResponse(rl.resetAt)

    // Case-insensitive, like sign-up and password reset: older rows were stored as typed.
    let user = await prisma.user.findFirst({ where: { email: { equals: inviteEmail, mode: 'insensitive' } } })
    let accountCreated = false

    if (!user) {
      // Placeholder account. The random password is never told to anyone: the invitee sets their own
      // through the password-reset OTP flow (proves they own the inbox), linked from the invite email.
      const hashedPassword = await bcrypt.hash(Math.random().toString(36).slice(2) + 'Aa1!', 12)
      user = await prisma.user.create({
        data: {
          email: inviteEmail,
          name: inviteEmail.split('@')[0],
          password: hashedPassword,
        },
      })
      accountCreated = true
    }

    // Check if already a member
    const existing = await prisma.workspaceMember.findUnique({
      where: { userId_workspaceId: { userId: user.id, workspaceId: currentMember.workspaceId } },
    })
    if (existing) {
      return NextResponse.json({ error: 'User is already a workspace member' }, { status: 409 })
    }

    const inviter = await prisma.user.findUnique({ where: { id: session.user.id }, select: { name: true, email: true } })
    const inviterName = inviter?.name?.trim() || inviter?.email || 'Someone'
    const workspaceName = currentMember.workspace?.name || 'a workspace'

    if (!accountCreated) {
      // An EXISTING account is only invited (security fix, owner 9 Dec 2026). It becomes a member when its owner
      // accepts (POST /api/workspaces/invitations/[id]/accept). Until then: no WorkspaceMember row, so no phone
      // number in GET members, no shared-workspace DM, no workspace absorption. absorbPersonalWorkspace is kept
      // only as a suggestion the invitee may take when accepting. One row per (workspace, invitee): re-inviting
      // refreshes the role, the inviter and the expiry.
      const fields = {
        role: effectiveRole,
        attendanceRole,
        inviterId: session.user.id,
        absorbPersonalWorkspace: absorbPersonalWorkspace === true,
        status: 'PENDING' as const,
        expiresAt: invitationExpiresAt(),
        respondedAt: null,
      }
      const invitation = await prisma.workspaceInvitation.upsert({
        where: { workspaceId_inviteeId: { workspaceId: currentMember.workspaceId, inviteeId: user.id } },
        create: { ...fields, workspaceId: currentMember.workspaceId, inviteeId: user.id },
        update: fields,
      })

      logAudit({ action: "create", entityType: "workspace_invitation", entityId: invitation.id, entityName: inviteEmail, userId: session.user.id, request: req, metadata: { role, attendanceRole, workspaceId: currentMember.workspaceId, inviteeId: user.id, expiresAt: invitation.expiresAt.toISOString() } })

      try {
        await notifyWorkspaceInvitation({ userId: user.id, invitationId: invitation.id, workspaceName, invitedByName: inviterName, actorId: session.user.id })
      } catch (e) {
        console.error('[members] invitation notification failed', e)
      }

      let emailSent = false
      try {
        const payload = workspaceInvitationEmail({ recipientName: user.name, inviterName, workspaceName })
        emailSent = await sendEmail({ ...payload, to: user.email })
        if (!emailSent) console.error('[members] invitation email NOT sent to', user.email)
      } catch (e) {
        console.error('[members] invitation email failed', e)
      }

      // Same status and keys as before so released apps keep decoding it; `member` is null because nobody joined.
      return NextResponse.json({
        status: 'pending',
        member: null,
        invitation: {
          id: invitation.id,
          status: invitation.status,
          role: invitation.role,
          attendanceRole: invitation.attendanceRole,
          invitee: { id: user.id, name: user.name, email: user.email, avatar: user.avatar ?? null },
          createdAt: invitation.createdAt,
          expiresAt: invitation.expiresAt,
        },
        absorbed: [] as string[],
        kept: [] as string[],
        emailSent,
        accountCreated: false,
      }, { status: 201 })
    }

    // A brand-new placeholder account (nobody owned it a moment ago): joins directly, as before. Its owner proves
    // the inbox through the set-your-password link in the email before they can sign in at all.
    const newMember = await prisma.workspaceMember.create({
      data: {
        userId: user.id,
        workspaceId: currentMember.workspaceId,
        role: effectiveRole,
        attendanceRole,
      },
      include: {
        user: { select: { id: true, name: true, email: true, avatar: true } },
      },
    })

    // Back into the project rooms of this workspace's projects they are (still) a member of.
    await syncUserRoomsSafe(user.id, "workspace-member-added")

    logAudit({ action: "create", entityType: "workspace_member", entityId: newMember.id, entityName: inviteEmail, userId: session.user.id, request: req, metadata: { role, attendanceRole, workspaceId: currentMember.workspaceId, accountCreated: true } })

    // Tell the person. Before this, a new address got a placeholder account nobody could sign in to
    // and no email at all; sign-up then refused them with "already exists" and they were stuck.
    // A failed send must NOT undo the invite — the membership is already made. Clients read
    // `emailSent` and tell the admin to pass the link on themselves.
    let emailSent = false
    try {
      const recipientEmail = newMember.user.email
      const payload = workspaceInviteNewUserEmail({ recipientName: newMember.user.name, recipientEmail, inviterName, workspaceName })
      emailSent = await sendEmail({ ...payload, to: recipientEmail })
      if (!emailSent) console.error('[members] invite email NOT sent to', recipientEmail)
    } catch (e) {
      console.error('[members] invite email failed', e)
    }

    return NextResponse.json({
      status: 'member',
      member: {
        id: newMember.id,
        userId: newMember.user.id,
        name: newMember.user.name,
        email: newMember.user.email,
        avatar: newMember.user.avatar,
        role: newMember.role,
        attendanceRole: newMember.attendanceRole,
        joinedAt: newMember.joinedAt,
      },
      absorbed: [] as string[],
      kept: [] as string[],
      emailSent,
      accountCreated,
    }, { status: 201 })
  } catch (error) {
    console.error("Error inviting workspace member:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const session = await auth()
    if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { memberId, role, attendanceRole, attendanceViewAll, workspaceId, attendanceShiftStartTime, attendanceShiftEndTime, attendanceShiftByDay, phoneNumber, flexiTimeEnabled, noGeofenceMode, approverId, restDays } = await req.json()

    // Per-person shift times: "HH:mm", or null/"" to clear (inherit team/office shift).
    const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/
    const normalizeShift = (v: unknown): string | null | undefined => {
      if (v === undefined) return undefined // not being changed
      if (v === null || v === "") return null // explicit clear
      return typeof v === "string" && TIME_RE.test(v.trim()) ? v.trim() : "__invalid__"
    }
    const shiftStart = normalizeShift(attendanceShiftStartTime)
    const shiftEnd = normalizeShift(attendanceShiftEndTime)
    if (shiftStart === "__invalid__" || shiftEnd === "__invalid__") {
      return NextResponse.json({ error: 'Format jam shift harus HH:mm (contoh 09:00).' }, { status: 400 })
    }

    // Per-weekday overrides: a map keyed by ISO weekday "1".."7" → { start, end } (HH:mm). The whole
    // map is replaced on save; omit a day to use the default, send {} or null to clear all overrides.
    const WEEKDAY_KEYS = new Set(["1", "2", "3", "4", "5", "6", "7"])
    const normalizeShiftByDay = (v: unknown): "skip" | "clear" | "invalid" | Record<string, { start: string; end: string }> => {
      if (v === undefined) return "skip"
      if (v === null) return "clear"
      if (typeof v !== "object" || Array.isArray(v)) return "invalid"
      const entries = Object.entries(v as Record<string, unknown>)
      if (entries.length === 0) return "clear"
      if (entries.length > 7) return "invalid"
      const out: Record<string, { start: string; end: string }> = {}
      for (const [k, val] of entries) {
        if (!WEEKDAY_KEYS.has(k) || !val || typeof val !== "object") return "invalid"
        const start = (val as Record<string, unknown>).start
        const end = (val as Record<string, unknown>).end
        if (typeof start !== "string" || typeof end !== "string") return "invalid"
        const s = start.trim()
        const e = end.trim()
        if (!TIME_RE.test(s) || !TIME_RE.test(e) || s === e) return "invalid"
        out[k] = { start: s, end: e }
      }
      return out
    }
    const byDay = normalizeShiftByDay(attendanceShiftByDay)
    if (byDay === "invalid") {
      return NextResponse.json({ error: 'Shift per-hari tidak valid (format HH:mm, jam masuk ≠ keluar).' }, { status: 400 })
    }
    // Shift is a pair: when touched, both must be provided together (both set OR both cleared).
    // Prevents an orphaned half-config (which would be invisible in the UI) via direct API calls.
    if (attendanceShiftStartTime !== undefined || attendanceShiftEndTime !== undefined) {
      const bothCleared = shiftStart === null && shiftEnd === null
      const bothSet = typeof shiftStart === "string" && typeof shiftEnd === "string"
      if (!bothCleared && !bothSet) {
        return NextResponse.json({ error: 'Isi jam masuk & keluar dua-duanya (atau kosongin dua-duanya).' }, { status: 400 })
      }
      if (bothSet) {
        const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))
        // Overnight/cross-midnight shifts (start > end, e.g. 15:00 → 00:00) are valid — the shift
        // window adds 24h. Only identical start==end (zero-length / ambiguous 24h) is rejected.
        if (toMin(shiftStart) === toMin(shiftEnd)) {
          return NextResponse.json({ error: 'Jam masuk & keluar tidak boleh sama.' }, { status: 400 })
        }
      }
    }

    const currentMember = await getWorkspaceAndRole(session.user.id, workspaceId)
    if (!currentMember) return NextResponse.json({ error: 'No workspace found' }, { status: 404 })
    const tier = callerTier(currentMember.role)
    // Managing members requires BoD+ (tier ≥ 3); Manager/Staff cannot.
    if (tier < 3) {
      return NextResponse.json({ error: 'Only One Above All / BoD can manage members' }, { status: 403 })
    }

    if (!memberId) return NextResponse.json({ error: 'memberId is required' }, { status: 400 })
    if (role !== undefined && !ASSIGNABLE_ROLES.includes(role)) {
      return NextResponse.json({ error: 'Invalid role' }, { status: 400 })
    }
    if (attendanceRole !== undefined && !['NONE', 'SUPERVISOR'].includes(attendanceRole)) {
      return NextResponse.json({ error: 'Invalid attendance role' }, { status: 400 })
    }
    if (attendanceViewAll !== undefined && typeof attendanceViewAll !== 'boolean') {
      return NextResponse.json({ error: 'attendanceViewAll must be boolean' }, { status: 400 })
    }
    if (flexiTimeEnabled !== undefined && typeof flexiTimeEnabled !== 'boolean') {
      return NextResponse.json({ error: 'flexiTimeEnabled must be boolean' }, { status: 400 })
    }
    if (noGeofenceMode !== undefined && typeof noGeofenceMode !== 'boolean') {
      return NextResponse.json({ error: 'noGeofenceMode must be boolean' }, { status: 400 })
    }
    // Rest days: ISO weekdays 1..7, de-duplicated, sorted. [] clears. Seven would mean "never works".
    let restDaysClean: number[] | undefined
    if (restDays !== undefined) {
      if (!Array.isArray(restDays) || restDays.some((d) => !Number.isInteger(d) || d < 1 || d > 7)) {
        return NextResponse.json({ error: 'restDays must be an array of weekdays 1 (Mon) to 7 (Sun)' }, { status: 400 })
      }
      restDaysClean = [...new Set(restDays as number[])].sort((a, b) => a - b)
      if (restDaysClean.length >= 7) return NextResponse.json({ error: 'A member cannot rest every day of the week' }, { status: 400 })
    }
    if (approverId !== undefined && approverId !== null && typeof approverId !== 'string') {
      return NextResponse.json({ error: 'approverId must be a string or null' }, { status: 400 })
    }

    const targetMember = await prisma.workspaceMember.findUnique({
      where: { id: memberId },
    })

    if (!targetMember || targetMember.workspaceId !== currentMember.workspaceId) {
      return NextResponse.json({ error: 'Member not found' }, { status: 404 })
    }

    // You can only assign a role you outrank, and can't modify someone at/above your own tier.
    if (role !== undefined) {
      if (!canAssign(tier, role)) {
        return NextResponse.json({ error: 'Kamu tidak bisa memberikan role itu (di atas level kamu).' }, { status: 403 })
      }
      const targetTier = callerTier(targetMember.role)
      if (tier !== 4 && targetTier >= tier) {
        return NextResponse.json({ error: 'Kamu tidak bisa mengubah role member yang setara/di atas kamu.' }, { status: 403 })
      }
    }

    // "Staff Management" (owner, 27 Oct 2026): STAFF + read-only view of everyone's attendance. Same gate as a
    // role change (BoD+ above, and never on someone at/above your own tier), and only on a STAFF row: the role
    // this request leaves them with. Moving someone off STAFF drops it, so a later demotion never revives it.
    const finalRole = (role ?? targetMember.role) as string
    let viewAllNext: boolean | undefined = undefined
    if (attendanceViewAll !== undefined) {
      const targetTier = callerTier(targetMember.role)
      if (tier !== 4 && targetTier >= tier) {
        return NextResponse.json({ error: 'Kamu tidak bisa mengubah akses member yang setara/di atas kamu.' }, { status: 403 })
      }
      if (attendanceViewAll === true && finalRole !== 'STAFF') {
        return NextResponse.json({ error: 'Staff Management hanya untuk role Staff.', code: 'STAFF_ONLY' }, { status: 400 })
      }
      viewAllNext = attendanceViewAll
    }
    if (role !== undefined && finalRole !== 'STAFF' && targetMember.attendanceViewAll) viewAllNext = false

    // Bagan Approval — rantai bebas. Tepi boleh dari siapa pun ke siapa pun di workspace yang
    // sama, apa pun perannya (owner: A → B → C). Dua hal yang dijaga di sini: bukan
    // diri sendiri, dan tidak melingkar — lingkaran berarti sebuah request yang tidak pernah
    // sampai ke siapa pun.
    if (approverId !== undefined) {
      if (tier < WORKSPACE_HIERARCHY.BOD) {
        return NextResponse.json({ error: 'Hanya BoD ke atas yang bisa mengatur Bagan Approval.' }, { status: 403 })
      }
      if (approverId !== null) {
        if (approverId === targetMember.userId) {
          return NextResponse.json({ error: 'Tidak bisa jadi approver dirinya sendiri.' }, { status: 400 })
        }
        const approverMember = await prisma.workspaceMember.findUnique({
          where: { userId_workspaceId: { userId: approverId, workspaceId: currentMember.workspaceId } },
          select: { approverId: true },
        })
        if (!approverMember) {
          return NextResponse.json({ error: 'Approver bukan anggota workspace ini.' }, { status: 400 })
        }
        // Naik dari calon approver sampai puncak. Kalau bertemu orang yang sedang diatur, tepi
        // ini menutup lingkaran. Batas 64 langkah cuma pagar — rantainya paling panjang 4.
        let cursor: string | null = approverMember.approverId
        for (let i = 0; cursor && i < 64; i++) {
          if (cursor === targetMember.userId) {
            return NextResponse.json({ error: 'Itu bikin lingkaran: orang itu (atau atasannya) sudah lapor ke orang ini.' }, { status: 400 })
          }
          const up: { approverId: string | null } | null = await prisma.workspaceMember.findUnique({
            where: { userId_workspaceId: { userId: cursor, workspaceId: currentMember.workspaceId } },
            select: { approverId: true },
          })
          cursor = up?.approverId ?? null
        }
      }
    }

    // Perubahan peran tidak lagi memutus tepi: rantai bebas tidak bergantung pada peran. Dibiarkan
    // sebagai daftar kosong supaya bentuk balasan (dan klien yang membacanya) tidak berubah.
    const orphaned: Array<{ id: string; name: string | null }> = []

    // BoD+ can set this member's phone number (contact detail on the account).
    if (phoneNumber !== undefined) {
      let normalized: string | null = null
      if (phoneNumber !== null && phoneNumber !== "") {
        if (typeof phoneNumber !== "string" || !isLikelyPhoneNumber(phoneNumber)) {
          return NextResponse.json({ error: 'Nomor HP tidak valid.' }, { status: 400 })
        }
        normalized = normalizeIndonesianPhoneNumber(phoneNumber)
      }
      // The number belongs to the whole account, not to this workspace.
      // Only checked when it actually changes: the member editor re-sends the unchanged number with
      // every save (shift, rest days…), and those saves must keep working.
      const currentPhone = await prisma.user.findUnique({ where: { id: targetMember.userId }, select: { phoneNumber: true } })
      if ((currentPhone?.phoneNumber ?? null) !== normalized) {
        if (!(await canWriteGlobalAccount(session.user.id, targetMember.userId))) {
          return NextResponse.json({ error: 'Kamu tidak bisa mengubah nomor HP akun ini.' }, { status: 403 })
        }
        await prisma.user.update({ where: { id: targetMember.userId }, data: { phoneNumber: normalized } })
      }
    }

    // Bagan Approval edits are serialised per workspace and the loop walk runs again inside, against
    // committed rows: two edits at once (A → B and B → A — two BoD, or a double drag) each passed the walk
    // above on its own and together closed a loop, so a request of either reached nobody.
    const CYCLE = Symbol("approval-cycle")
    const updated = await prisma.$transaction(async (tx) => {
      if (approverId !== undefined && approverId !== null) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`approval-chart|${currentMember.workspaceId}`})::int8)`
        let cursor: string | null = (await tx.workspaceMember.findUnique({
          where: { userId_workspaceId: { userId: approverId, workspaceId: currentMember.workspaceId } },
          select: { approverId: true },
        }))?.approverId ?? null
        for (let i = 0; cursor && i < 64; i++) {
          if (cursor === targetMember.userId) throw CYCLE
          const up: { approverId: string | null } | null = await tx.workspaceMember.findUnique({
            where: { userId_workspaceId: { userId: cursor, workspaceId: currentMember.workspaceId } },
            select: { approverId: true },
          })
          cursor = up?.approverId ?? null
        }
      }
      return tx.workspaceMember.update({
        where: { id: memberId },
        data: {
          ...(role !== undefined ? { role } : {}),
          ...(attendanceRole !== undefined ? { attendanceRole } : {}),
          ...(viewAllNext !== undefined ? { attendanceViewAll: viewAllNext } : {}),
          ...(shiftStart !== undefined ? { attendanceShiftStartTime: shiftStart } : {}),
          ...(shiftEnd !== undefined ? { attendanceShiftEndTime: shiftEnd } : {}),
          ...(byDay === "skip" ? {} : { attendanceShiftByDay: byDay === "clear" ? Prisma.DbNull : byDay }),
          ...(flexiTimeEnabled !== undefined ? { flexiTimeEnabled } : {}),
          ...(noGeofenceMode !== undefined ? { noGeofenceMode } : {}),
          ...(restDaysClean !== undefined ? { restDays: restDaysClean } : {}),
          ...(approverId !== undefined ? { approverId } : {}),
        },
        include: {
          user: { select: { id: true, name: true, email: true, avatar: true, phoneNumber: true } },
          approver: { select: { id: true, name: true, avatar: true } },
        },
      })
    }).catch((e: unknown) => { if (e === CYCLE) return null; throw e })
    if (!updated) {
      return NextResponse.json({ error: 'Itu bikin lingkaran: orang itu (atau atasannya) sudah lapor ke orang ini.' }, { status: 400 })
    }

    // Old → new for exactly the fields this request touched (targetMember is the full row read above,
    // so no extra query). The old metadata logged only new values and, for anything but role/shift/
    // approver, nothing at all — hence the many `{}` rows. The legacy keys stay for older readers.
    // The phone number is personal data: recorded as changed, never its value.
    const memberChanges: Record<string, unknown> = auditDiff(
      {
        role: targetMember.role,
        attendanceRole: targetMember.attendanceRole,
        attendanceViewAll: targetMember.attendanceViewAll,
        attendanceShiftStartTime: targetMember.attendanceShiftStartTime,
        attendanceShiftEndTime: targetMember.attendanceShiftEndTime,
        attendanceShiftByDay: targetMember.attendanceShiftByDay,
        flexiTimeEnabled: targetMember.flexiTimeEnabled,
        noGeofenceMode: targetMember.noGeofenceMode,
        restDays: targetMember.restDays,
        approverId: targetMember.approverId,
      },
      {
        role,
        attendanceRole,
        attendanceViewAll: viewAllNext,
        attendanceShiftStartTime: shiftStart,
        attendanceShiftEndTime: shiftEnd,
        attendanceShiftByDay: byDay === "skip" ? undefined : byDay === "clear" ? null : byDay,
        flexiTimeEnabled,
        noGeofenceMode,
        restDays: restDaysClean,
        approverId,
      },
    )
    if (phoneNumber !== undefined) memberChanges.phoneNumber = { redacted: true }
    logAudit({ action: "update", entityType: "workspace_member", entityId: memberId, entityName: updated.user.name, userId: session.user.id, request: req, metadata: { newRole: role, attendanceRole, ...(viewAllNext !== undefined ? { attendanceViewAll: viewAllNext } : {}), attendanceShiftStartTime: shiftStart, attendanceShiftEndTime: shiftEnd, ...(approverId !== undefined ? { approverId } : {}), ...(orphaned.length ? { orphanedReports: orphaned.map((o) => o.id) } : {}), targetUserId: targetMember.userId, changes: memberChanges } })

    return NextResponse.json({
      member: {
        id: updated.id,
        userId: updated.user.id,
        name: updated.user.name,
        email: updated.user.email,
        avatar: updated.user.avatar,
        phoneNumber: updated.user.phoneNumber,
        role: updated.role,
        attendanceViewAll: updated.role === "STAFF" && updated.attendanceViewAll,
        attendanceRole: updated.attendanceRole,
        attendanceShiftStartTime: updated.attendanceShiftStartTime,
        attendanceShiftEndTime: updated.attendanceShiftEndTime,
        attendanceShiftByDay: updated.attendanceShiftByDay ?? null,
        flexiTimeEnabled: updated.flexiTimeEnabled,
        noGeofenceMode: updated.noGeofenceMode,
        approverId: updated.approverId,
        approver: updated.approver,
        joinedAt: updated.joinedAt,
      },
      // Nama-nama yang kehilangan approver karena perubahan peran ini. Kosong = tidak ada.
      orphaned,
    })
  } catch (error) {
    console.error("Error updating workspace member role:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const session = await auth()
    if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const requestedWorkspaceId = req.nextUrl.searchParams.get('workspaceId') || undefined
    const currentMember = await getWorkspaceAndRole(session.user.id, requestedWorkspaceId)
    if (!currentMember) return NextResponse.json({ error: 'No workspace found' }, { status: 404 })
    // BoD and above only, as every other member change (audit 28 Sep 2026: Managers could remove
    // anyone, One Above All included).
    const tier = callerTier(currentMember.role)
    if (tier < WORKSPACE_HIERARCHY.BOD) {
      return NextResponse.json({ error: 'Hanya BoD ke atas yang bisa mengeluarkan anggota.' }, { status: 403 })
    }

    const { searchParams } = new URL(req.url)
    const memberId = searchParams.get('memberId')
    if (!memberId) return NextResponse.json({ error: 'memberId is required' }, { status: 400 })

    // Prevent removing yourself
    const targetMember = await prisma.workspaceMember.findUnique({ where: { id: memberId } })
    if (!targetMember || targetMember.workspaceId !== currentMember.workspaceId) {
      return NextResponse.json({ error: 'Member not found' }, { status: 404 })
    }
    if (targetMember.userId === session.user.id) {
      return NextResponse.json({ error: 'Cannot remove yourself' }, { status: 400 })
    }
    // Only someone who outranks them (One Above All excepted).
    if (tier !== 4 && callerTier(targetMember.role) >= tier) {
      return NextResponse.json({ error: 'Kamu tidak bisa mengeluarkan anggota yang setara atau di atas level kamu.' }, { status: 403 })
    }

    await prisma.workspaceMember.delete({ where: { id: memberId } })

    // Out of this workspace's chat rooms — project rooms and its groups/DMs — at once. Until 8 Oct 2026
    // a removed member kept reading and writing them and got a push for every message.
    await syncUserRoomsSafe(targetMember.userId, "workspace-member-removed")

    logAudit({ action: "delete", entityType: "workspace_member", entityId: memberId, userId: session.user.id, request: req })

    return NextResponse.json({ message: 'Member removed' })
  } catch (error) {
    console.error("Error removing workspace member:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
