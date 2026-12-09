export const dynamic = "force-dynamic"

import { noteAttendanceChanged } from "@/lib/attendance-broadcast"
import { pingActorAfter } from "@/lib/attendance-realtime"
import { NextRequest, NextResponse } from "next/server"
import { attendanceRequestReader } from "@/lib/upload-access"
import prisma from "@/lib/prisma"
import { auth } from "@/lib/auth"
import { logAudit } from "@/lib/audit"
import { restorableDelete } from "@/lib/deletion-snapshot"
import {
  attendancePeriodKey,
  attendancePeriodRange,
  formatAttendanceDateKey,
  enumerateAttendanceDates,
  getAttendanceWorkspaceContext,
  getPrimaryAttendanceTeam,
  parseDateOnlyToUtc,
  serializeAttendanceRequest,
} from "@/lib/attendance"
import { dayOffUsageKey, effectiveDayOffQuotas } from "@/lib/day-off-usage"
import { lockAttendanceRequests } from "@/lib/attendance-day-lock"

const DEFAULT_DAYOFF_QUOTA = 4 // workspace default; overridable per-person via PATCH
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const MONTH_RE = /^\d{4}-\d{2}$/

// BoD-only per-user day-off management for the Control Room → Members tab.
//   GET    ?userId=&month=YYYY-MM  -> list that user's day-offs for the month + usage
//   POST   { userId, date, reason? } -> grant an APPROVED day-off (no quota cap)
//   DELETE ?id=                     -> remove a day-off request

async function gate(req: NextRequest, opts: { read?: boolean } = {}) {
  const session = await auth()
  if (!session?.user?.id) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) }
  const ctx = await getAttendanceWorkspaceContext(session.user.id)
  if (!ctx.workspace) return { error: NextResponse.json({ error: "No workspace membership found" }, { status: 404 }) }
  // GET may also be Staff Management (read only, owner 27 Oct 2026); POST / DELETE stay BoD / OAA.
  if (opts.read === true && ctx.canViewAllAttendance) return { session, workspaceId: ctx.workspace.id, ctx }
  if (!ctx.canManageAttendance) return { error: NextResponse.json({ error: "Hanya direksi ke atas yang bisa atur day-off." }, { status: 403 }) }
  return { session, workspaceId: ctx.workspace.id, ctx }
}

export async function GET(req: NextRequest) {
  try {
    const g = await gate(req, { read: true })
    if (g.error) return g.error
    const { workspaceId } = g
    // A day-off's document link goes only to who may read the request (lib/upload-access.ts).
    const canReadRequest = attendanceRequestReader(g.session.user.id, g.ctx)

    const userId = (req.nextUrl.searchParams.get("userId") ?? "").trim()
    if (!userId) return NextResponse.json({ error: "userId is required" }, { status: 400 })
    // DAY_OFF quota window = the 28→27 payroll period (default: the period today falls in).
    const month = (req.nextUrl.searchParams.get("month") ?? "").trim() || attendancePeriodKey()
    if (!MONTH_RE.test(month)) return NextResponse.json({ error: "Bulan harus format YYYY-MM." }, { status: 400 })
    const { start, end } = attendancePeriodRange(month)

    const member = await prisma.workspaceMember.findUnique({
      where: { userId_workspaceId: { userId, workspaceId } },
      select: { dayOffQuota: true },
    })
    // `quota` = this period's allowance (base + extra days granted for it); the editable setting is
    // `quotaOverride` (null = default) — the iOS editor reads that one, the web editor `baseQuota`.
    const allowance = (await effectiveDayOffQuotas(workspaceId, [{ userId, periodKey: month }])).get(dayOffUsageKey(userId, month))
    const quota = allowance?.quota ?? member?.dayOffQuota ?? DEFAULT_DAYOFF_QUOTA

    // Overlap window (matches the quota counting in the requests route): any day-off whose range
    // intersects the month, even if it starts in the previous month.
    const dayoffs = await prisma.attendanceRequest.findMany({
      where: {
        workspaceId,
        userId,
        type: "DAY_OFF",
        status: { in: ["PENDING", "APPROVED"] },
        startDate: { lte: end },
        endDate: { gte: start },
      },
      include: {
        user: { select: { id: true, name: true, email: true, avatar: true } },
        reviewedBy: { select: { id: true, name: true, email: true } },
        team: { select: { id: true, name: true } },
      },
      orderBy: { startDate: "asc" },
    })

    // "used" = day-off DAYS within the month (clip each row to [start, end]) — matches the 4/month cap.
    const used = dayoffs.reduce((sum, d) => {
      const clipStart = d.startDate.getTime() < start.getTime() ? start : d.startDate
      const clipEnd = d.endDate.getTime() > end.getTime() ? end : d.endDate
      return sum + enumerateAttendanceDates(clipStart, clipEnd).length
    }, 0)

    return NextResponse.json({
      month,
      quota,
      quotaOverride: member?.dayOffQuota ?? null,
      defaultQuota: DEFAULT_DAYOFF_QUOTA,
      // Additive (28 Sep 2026): quota = baseQuota + bonusDays.
      baseQuota: allowance?.base ?? member?.dayOffQuota ?? DEFAULT_DAYOFF_QUOTA,
      bonusDays: allowance?.bonus ?? 0,
      bonusGrants: (allowance?.grants ?? []).map((g) => ({ id: g.id, days: g.days, reason: g.reason })),
      used,
      dayoffs: dayoffs.map((d) => {
        const row = serializeAttendanceRequest(d)
        return canReadRequest(d) ? row : { ...row, supportingDocumentUrl: null, supportingDocumentName: null }
      }),
    })
  } catch (error) {
    console.error("Error listing day-offs:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}

// Set (or reset) a member's monthly day-off quota override.
//   PATCH { userId, quota }  -> quota = integer 0..366, or null/"" to reset to the default (4)
async function handlePATCH(req: NextRequest) {
  try {
    const g = await gate(req)
    if (g.error) return g.error
    const { session, workspaceId } = g

    const body = await req.json().catch(() => ({}))
    const userId = String(body?.userId ?? "").trim()
    if (!userId) return NextResponse.json({ error: "userId is required" }, { status: 400 })

    let quota: number | null
    if (body?.quota === null || body?.quota === undefined || body?.quota === "") {
      quota = null // reset to default
    } else {
      const n = Number(body.quota)
      if (!Number.isInteger(n) || n < 0 || n > 366) {
        return NextResponse.json({ error: "Jatah day-off harus angka bulat 0–366." }, { status: 400 })
      }
      quota = n
    }

    const target = await prisma.workspaceMember.findUnique({
      where: { userId_workspaceId: { userId, workspaceId } },
      select: { id: true, dayOffQuota: true },
    })
    if (!target) return NextResponse.json({ error: "User bukan member workspace ini." }, { status: 404 })

    await prisma.workspaceMember.update({ where: { id: target.id }, data: { dayOffQuota: quota } })

    try {
      await logAudit({
        action: "update",
        entityType: "workspace_member",
        entityId: target.id,
        entityName: `dayoff-quota:${userId}`,
        userId: session.user.id,
        request: req,
        metadata: { reason: "admin_dayoff_quota", quota, targetUserId: userId, changes: { dayOffQuota: { from: target.dayOffQuota ?? null, to: quota } } },
      })
    } catch { /* audit best-effort */ }

    return NextResponse.json({ quota: quota ?? DEFAULT_DAYOFF_QUOTA, quotaOverride: quota })
  } catch (error) {
    console.error("Error setting day-off quota:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}

async function handlePOST(req: NextRequest) {
  try {
    const g = await gate(req)
    if (g.error) return g.error
    const { session, workspaceId } = g

    const body = await req.json().catch(() => ({}))
    const userId = String(body?.userId ?? "").trim()
    const date = String(body?.date ?? "").trim()
    const reason = String(body?.reason ?? "").trim()
    if (!userId) return NextResponse.json({ error: "userId is required" }, { status: 400 })
    if (!DATE_RE.test(date)) return NextResponse.json({ error: "Tanggal harus format YYYY-MM-DD." }, { status: 400 })

    // Target must be a member of this workspace.
    const target = await prisma.workspaceMember.findUnique({
      where: { userId_workspaceId: { userId, workspaceId } },
      select: { id: true },
    })
    if (!target) return NextResponse.json({ error: "User bukan member workspace ini." }, { status: 404 })

    const day = parseDateOnlyToUtc(date)

    const primary = await getPrimaryAttendanceTeam(userId, workspaceId)
    // Idempotent: skip if a day-off already covers that date. Checked and inserted under the person's
    // request lock (race audit H3), so a double click cannot grant the same day twice.
    const created = await prisma.$transaction(async (tx) => {
      await lockAttendanceRequests(tx, userId)
      const existing = await tx.attendanceRequest.findFirst({
        where: {
          workspaceId, userId, type: "DAY_OFF",
          status: { in: ["PENDING", "APPROVED"] },
          startDate: { lte: day }, endDate: { gte: day },
        },
        select: { id: true },
      })
      if (existing) return null
      return tx.attendanceRequest.create({
        data: {
          userId,
          workspaceId,
          teamId: primary?.teamId ?? null,
          type: "DAY_OFF",
          status: "APPROVED",
          startDate: day,
          endDate: day,
          reason: reason || "Day-off diatur oleh direksi (Control Room)",
          reviewNote: "Diatur via Control Room",
          approvalSource: "ADMIN",
          reviewedAt: new Date(),
          reviewedById: session.user.id,
        },
        include: {
          user: { select: { id: true, name: true, email: true, avatar: true } },
          reviewedBy: { select: { id: true, name: true, email: true } },
          team: { select: { id: true, name: true } },
        },
      })
    })
    if (!created) return NextResponse.json({ error: "Sudah ada day-off di tanggal itu." }, { status: 409 })

    try {
      await logAudit({
        action: "create",
        entityType: "attendance_request",
        entityId: created.id,
        entityName: `dayoff:${created.user?.name ?? userId}`,
        userId: session.user.id,
        request: req,
        metadata: { reason: "admin_dayoff_grant", date },
      })
    } catch { /* audit best-effort */ }

    noteAttendanceChanged(created.userId, "dayoff", created.id, created.startDate)
    return NextResponse.json({ dayoff: serializeAttendanceRequest(created) }, { status: 201 })
  } catch (error) {
    console.error("Error granting day-off:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}

async function handleDELETE(req: NextRequest) {
  try {
    const g = await gate(req)
    if (g.error) return g.error
    const { session, workspaceId } = g

    const id = (req.nextUrl.searchParams.get("id") ?? "").trim()
    if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 })

    const target = await prisma.attendanceRequest.findUnique({
      where: { id },
      select: { id: true, workspaceId: true, type: true, userId: true, startDate: true, endDate: true, user: { select: { name: true } } },
    })
    if (!target || target.workspaceId !== workspaceId || target.type !== "DAY_OFF") {
      return NextResponse.json({ error: "Day-off tidak ditemukan." }, { status: 404 })
    }

    // Named in the audit and kept first, so Control Room → Audit can restore it.
    const start = formatAttendanceDateKey(target.startDate)
    const end = formatAttendanceDateKey(target.endDate)
    const who = target.user?.name ?? "Someone"
    await restorableDelete({
      entityType: "attendance_request", entityId: id,
      entityName: `${who} · day off ${start}${end !== start ? ` → ${end}` : ""}`,
      workspaceId, userId: session.user.id, request: req,
      metadata: { reason: "admin_dayoff_delete", type: "DAY_OFF", targetUserId: target.userId, requesterName: who, startDate: start, endDate: end },
      meta: { open: { type: "attendance_request", id } },
      remove: (tx) => tx.attendanceRequest.delete({ where: { id } }),
    })

    noteAttendanceChanged(target.userId, "dayoff", id, target.startDate)
    return NextResponse.json({ message: "Day-off dihapus." })
  } catch (error) {
    console.error("Error deleting day-off:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}

// C-17: the actor's other devices refetch (lib/attendance-realtime.ts).
export const PATCH = pingActorAfter("dayoff", handlePATCH)
export const POST = pingActorAfter("dayoff", handlePOST)
export const DELETE = pingActorAfter("dayoff", handleDELETE)
