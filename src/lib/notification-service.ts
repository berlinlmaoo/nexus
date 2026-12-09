import { createHash } from "crypto"
import prisma from "@/lib/prisma"
import { resolveAttendanceApprovers } from "@/lib/attendance-approvers"
import { dayOffBalances, dayOffPeriodOf, dayOffUsageKey } from "@/lib/day-off-usage"
import { sendPushToUser, sendPushToUsers, type PushPayload } from "@/lib/apns"
import { ORG_WORKSPACE_ID } from "@/lib/org"
import { pushImageUrl } from "@/lib/feed-push-image"
import { emitNotification } from "@/lib/socket-emitter"
import {
  sendEmail,
  taskAssignedEmail,
  taskDueSoonEmail,
  commentMentionEmail,
  projectInviteEmail,
  statusUpdateEmail,
} from "@/lib/email"
import { createLogger } from "@/lib/logger"
import { publicBaseUrl, publicUrl } from "./public-url"
import { bi, dayText, recipientLang, recipientLangs, type NotifLang, type NotifTexts } from "@/lib/notification-text"

const log = createLogger("notifications")

// ── Helpers ─────────────────────────────────────────────────────

const DEFAULT_PREFS = {
  emailEnabled: true,
  desktopEnabled: false,
  desktopSoundEnabled: true,
  taskAssigned: true,
  taskDueSoon: true,
  commentMention: true,
  projectInvite: true,
  statusUpdate: true,
  automation: true,
}

type NotifPrefs = typeof DEFAULT_PREFS

async function isUserDnd(userId: string): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { dndUntil: true },
  })
  if (!user?.dndUntil) return false
  return new Date(user.dndUntil) > new Date()
}

async function getUserPrefs(userId: string): Promise<NotifPrefs> {
  const pref = await prisma.notificationPreference.findUnique({
    where: { userId },
  })
  return {
    emailEnabled: pref?.emailEnabled ?? DEFAULT_PREFS.emailEnabled,
    desktopEnabled: pref?.desktopEnabled ?? DEFAULT_PREFS.desktopEnabled,
    desktopSoundEnabled: pref?.desktopSoundEnabled ?? DEFAULT_PREFS.desktopSoundEnabled,
    taskAssigned: pref?.taskAssigned ?? DEFAULT_PREFS.taskAssigned,
    taskDueSoon: pref?.taskDueSoon ?? DEFAULT_PREFS.taskDueSoon,
    commentMention: pref?.commentMention ?? DEFAULT_PREFS.commentMention,
    projectInvite: pref?.projectInvite ?? DEFAULT_PREFS.projectInvite,
    statusUpdate: pref?.statusUpdate ?? DEFAULT_PREFS.statusUpdate,
    automation: pref?.automation ?? DEFAULT_PREFS.automation,
  }
}

/** Batch-fetch DND status for multiple users in a single query */
async function getBatchDndStatus(userIds: string[]): Promise<Set<string>> {
  if (userIds.length === 0) return new Set()
  const now = new Date()
  const dndUsers = await prisma.user.findMany({
    where: { id: { in: userIds }, dndUntil: { gt: now } },
    select: { id: true },
  })
  return new Set(dndUsers.map((u) => u.id))
}

/** Batch-fetch notification prefs for multiple users in a single query */
async function getBatchPrefs(userIds: string[]): Promise<Map<string, NotifPrefs>> {
  if (userIds.length === 0) return new Map()
  const prefs = await prisma.notificationPreference.findMany({
    where: { userId: { in: userIds } },
  })
  const map = new Map<string, NotifPrefs>()
  for (const userId of userIds) {
    const pref = prefs.find((p) => p.userId === userId)
    map.set(userId, {
      emailEnabled: pref?.emailEnabled ?? DEFAULT_PREFS.emailEnabled,
          desktopEnabled: pref?.desktopEnabled ?? DEFAULT_PREFS.desktopEnabled,
      desktopSoundEnabled: pref?.desktopSoundEnabled ?? DEFAULT_PREFS.desktopSoundEnabled,
          taskAssigned: pref?.taskAssigned ?? DEFAULT_PREFS.taskAssigned,
      taskDueSoon: pref?.taskDueSoon ?? DEFAULT_PREFS.taskDueSoon,
      commentMention: pref?.commentMention ?? DEFAULT_PREFS.commentMention,
      projectInvite: pref?.projectInvite ?? DEFAULT_PREFS.projectInvite,
      statusUpdate: pref?.statusUpdate ?? DEFAULT_PREFS.statusUpdate,
      automation: pref?.automation ?? DEFAULT_PREFS.automation,
    })
  }
  return map
}

// Slack delivery was removed (owner, 25 Oct 2026): NotificationPreference.slackEnabled / slackWebhook stay in the
// table for old rows but nothing reads them, and the server never sends to a user-supplied URL.

/**
 * Write one notification row, then fan it out to the socket and (optionally) APNs.
 *
 * `dedupeWindowMs` is opt-in, and opt-in on purpose. The suppression has to live HERE rather than at
 * a call site because the push and the socket emit happen inside this function: a guard bolted on
 * outside would stop the row and still buzz the phone. But it must not be the default, because the
 * same helper carries chat (`/api/conversations/[id]/messages`), where two identical short replies a
 * minute apart ("ok", "noted") are two real events. Notification identity is not event identity for
 * every type, so the type's author declares the window it wants.
 *
 * The key is (userId, type, link, message) — an exact repeat of something we already told this
 * person, about the same thing, within the window. `notifyAttendanceReminder` hand-rolls the same
 * shape with no window (one reminder per shift, forever); this is that idea made reusable.
 *
 * Returns null when the notification was suppressed.
 *
 * `dedupeKey` (16 Oct 2026, race audit LOW): a deterministic identity for a cron-driven notification, type +
 * target + period. The row is inserted with ON CONFLICT DO NOTHING against the partial unique index
 * Notification_dedupeKey_key (prisma/sql/2026-10-16-notification-dedupe-key.sql): of two runs that both passed
 * their "already sent?" check, one stores the row and pushes, the other gets null and sends nothing. A windowed
 * call (`dedupeWindowMs`) gets one derived from the window: the same text to the same person in the same window
 * bucket — a subset of what the window check already suppresses, so it never drops a notification the window
 * would have let through. Ad-hoc notifications pass neither and are inserted as before.
 */
/**
 * Offboarded people (User.deactivatedAt, lib/offboarding.ts) get no notifications: they can't sign in
 * to read them, and a push to a phone that left the company is a leak. One primary-key lookup per
 * recipient, remembered for a minute so a fan-out to the whole office stays cheap. The offboard and
 * reinstate routes call forgetRecipientState so the change counts at once in this process.
 */
const RECIPIENT_STATE_MS = 60_000
const recipientDeactivated = new Map<string, { deactivated: boolean; at: number }>()

export function forgetRecipientState(userId: string) {
  recipientDeactivated.delete(userId)
}

async function isDeactivatedRecipient(userId: string): Promise<boolean> {
  const hit = recipientDeactivated.get(userId)
  if (hit && Date.now() - hit.at < RECIPIENT_STATE_MS) return hit.deactivated
  try {
    const row = await prisma.user.findUnique({ where: { id: userId }, select: { deactivatedAt: true } })
    const deactivated = Boolean(row?.deactivatedAt)
    if (recipientDeactivated.size > 5000) recipientDeactivated.clear()
    recipientDeactivated.set(userId, { deactivated, at: Date.now() })
    return deactivated
  } catch {
    // Unreadable: deliver as before this check existed rather than drop a notification.
    return false
  }
}

export async function createInAppNotification(data: {
  userId: string
  type: string
  title: string
  message: string
  taskId?: string
  projectId?: string
  link?: string
  push?: boolean
  dedupeWindowMs?: number
  /** APNs aps.category (notification actions on iOS). Push only; the in-app row does not carry it. */
  pushCategory?: string
  /** Extra custom keys in the APNs payload. Push only. */
  pushData?: Record<string, string | number | boolean | null>
  /** aps.thread-id, so related pushes stack. Push only. */
  pushThreadId?: string
  /** Absolute picture URL for the expanded notification (apns.ts PushPayload.image). Push only. */
  pushImage?: string | null
  /** Who caused it (a person), for the sender's avatar on the row (13 Oct 2026). Null = system. */
  actorId?: string | null
  /** Both languages (notification-text.ts `bi`). title/message are then written in the recipient's language. */
  texts?: NotifTexts
  /** A cron-driven notification's identity (type + target + period): stored and pushed once. See above. */
  dedupeKey?: string
}) {
  if (await isDeactivatedRecipient(data.userId)) {
    log.info("notification skipped: recipient offboarded", { userId: data.userId, type: data.type })
    return null
  }
  if (data.texts) {
    const t = data.texts[(await recipientLang(data.userId)) ?? "en"]
    data = { ...data, title: t.title, message: t.message }
  }

  if (data.dedupeWindowMs && data.dedupeWindowMs > 0) {
    const since = new Date(Date.now() - data.dedupeWindowMs)
    const duplicate = await prisma.notification.findFirst({
      where: {
        userId: data.userId,
        type: data.type,
        link: data.link || null,
        message: data.message,
        createdAt: { gte: since },
      },
      select: { id: true },
    })
    if (duplicate) {
      log.info("notification suppressed as duplicate", { userId: data.userId, type: data.type })
      return null
    }
  }

  const row = {
    userId: data.userId,
    type: data.type,
    title: data.title,
    message: data.message,
    taskId: data.taskId || null,
    projectId: data.projectId || null,
    link: data.link || null,
    ...(data.actorId ? { actorId: data.actorId } : {}),
    ...(data.texts ? { texts: data.texts } : {}),
  }
  const dedupeKey = data.dedupeKey ?? (data.dedupeWindowMs && data.dedupeWindowMs > 0 ? windowDedupeKey(data, data.dedupeWindowMs) : undefined)
  let notification
  if (dedupeKey) {
    // INSERT … ON CONFLICT DO NOTHING RETURNING: nothing comes back when another run stored this key first.
    const [stored] = await prisma.notification.createManyAndReturn({ data: [{ ...row, dedupeKey }], skipDuplicates: true })
    if (!stored) {
      log.info("notification suppressed: dedupe key already stored", { userId: data.userId, type: data.type })
      return null
    }
    notification = stored
  } else {
    notification = await prisma.notification.create({ data: row })
  }

  // Real-time: push to user's socket room
  emitNotification(data.userId, JSON.parse(JSON.stringify(notification)))

  if (data.push) {
    await sendPushToUser(data.userId, {
      title: data.title,
      body: data.message,
      type: data.type,
      taskId: data.taskId,
      projectId: data.projectId,
      link: data.link,
      category: data.pushCategory,
      data: data.pushData,
      threadId: data.pushThreadId,
      image: data.pushImage,
      notificationId: notification.id,
    }).catch((error) => log.error("APNs delivery failed", { error: String(error) }))
  }

  return notification
}

/** The key of a windowed notification: same person, type, link and text, in the same window-sized bucket. */
function windowDedupeKey(data: { userId: string; type: string; link?: string; message: string }, windowMs: number): string {
  const what = createHash("sha256").update(`${data.link ?? ""}\u0000${data.message}`).digest("hex").slice(0, 24)
  return `window|${data.type}|${data.userId}|${what}|${windowMs}|${Math.floor(Date.now() / windowMs)}`
}

/**
 * Pengingat absen ke HP (in-app + push). `offsetMinutes` = berapa menit SEBELUM batas shift:
 * 30, 15, atau 0 (tepat waktu). Tiap offset punya notifikasi sendiri per hari — dedupe-nya lewat
 * `link`, yang memuat tanggal dan offset, jadi cron per-menit yang menabrak menit yang sama dua
 * kali tidak mengirim dua kali.
 */
export async function notifyAttendanceReminder(data: {
  userId: string
  kind: "checkin" | "checkout"
  attendanceDate: string
  shiftTime: string
  offsetMinutes?: number
}): Promise<boolean> {
  if (await isUserDnd(data.userId)) return false
  const off = data.offsetMinutes ?? 15
  const type = data.kind === "checkin" ? "attendance_checkin_reminder" : "attendance_checkout_reminder"
  const link = `/attendance?reminder=${data.kind}&date=${data.attendanceDate}&t=${off}`
  const existing = await prisma.notification.findFirst({
    where: { userId: data.userId, type, link },
    select: { id: true },
  })
  if (existing) return false
  const soon = off > 0 ? `${off} menit lagi` : "sekarang"
  const t = data.shiftTime
  const texts = data.kind === "checkin"
    ? bi(
        off > 0 ? [`Check-in in ${off} min`, `Your shift starts at ${t}. Don't forget to check in on NEXUS.`] : ["Time to check in", `It's ${t} — check in now so you're not marked late.`],
        off > 0 ? [`Absen masuk ${soon}`, `Jam masuk ${t}. Jangan lupa check-in di NEXUS.`] : ["Waktunya absen masuk", `Sudah jam ${t} — check-in sekarang supaya tidak tercatat telat.`]
)
    : bi(
        off > 0 ? [`Check-out in ${off} min`, `Your shift ends at ${t}. Don't forget to check out.`] : ["Time to check out", `It's ${t} — don't forget to check out before you leave.`],
        off > 0 ? [`Absen pulang ${soon}`, `Jam pulang ${t}. Jangan lupa check-out.`] : ["Waktunya absen pulang", `Sudah jam ${t} — jangan lupa check-out sebelum pulang.`]
)
  // The findFirst above stays for rows stored before the key existed; the key makes two overlapping runs one.
  const stored = await createInAppNotification({
    userId: data.userId,
    type,
    ...texts,
    link,
    push: true,
    dedupeKey: `attendance-reminder|${data.userId}|${data.kind}|${data.attendanceDate}|${off}`,
  })
  return stored !== null
}

/**
 * "Tercatat tanpa keterangan": the absence cron cut a day off because nobody checked in that day.
 *
 * The cut itself happens at 02:00 WIB (nexus-absence.timer), and nobody should be woken by it; this
 * is sent from /api/cron/absence-notify in the morning instead. Until it existed the person found out
 * — if at all — from a quota counter that had quietly gone down.
 *
 * Once per (person, date), forever: the key is the `link`, which carries the date, exactly as
 * `notifyAttendanceReminder` keys its reminders. The check and the write sit under an advisory lock
 * on that same pair, so two runs that overlap (a manual re-run while the timer fires) cannot both get
 * past the check. Do-not-disturb keeps the in-app row and drops only the buzz — this is a record of
 * something that happened, not a nudge whose moment passes.
 *
 * `dryRun` answers what WOULD be sent and never writes, locks or pushes.
 */
export async function notifyAttendanceAbsentRecorded(data: {
  userId: string
  /** The attendance date that was cut, "YYYY-MM-DD" (Asia/Jakarta). */
  dateKey: string
  quota: number
  used: number
  dryRun?: boolean
}): Promise<{ sent: boolean; skipped?: "already_sent" | "dry_run"; title: string; message: string; link: string; push: boolean }> {
  const type = "attendance_absent_recorded"
  // Opens Attendance on both clients (iOS NotificationTarget(path:) → .screen(.attendance); web
  // /attendance). The date rides along as the dedupe key and for a client that later wants to focus it.
  const link = `/attendance?absent=${data.dateKey}`
  const dayOf = (lang: NotifLang) => new Date(`${data.dateKey}T00:00:00.000Z`).toLocaleDateString(lang === "id" ? "id-ID" : "en-GB", { day: "numeric", month: "short", timeZone: "UTC" })
  // Never "lewat N hari": the allowance reads 4/4 at most, everywhere (see lib/day-off-usage).
  const remaining = Math.max(0, data.quota - data.used)
  const texts = bi(
    ["Recorded as absent", `You didn't check in on ${dayOf("en")} — 1 day off was used. ${remaining > 0 ? `This period: ${remaining} of ${data.quota} left.` : `This period's allowance is used up (${data.quota}/${data.quota}).`}`],
    ["Tercatat tanpa keterangan", `Kamu gak absen tanggal ${dayOf("id")} — dipotong 1 day off. ${remaining > 0 ? `Jatah periode ini: sisa ${remaining} dari ${data.quota}.` : `Jatah periode ini sudah habis (${data.quota}/${data.quota}).`}`]
)
  const { title, message } = texts.texts[(await recipientLang(data.userId)) ?? "en"]
  const push = !(await isUserDnd(data.userId))

  if (data.dryRun) {
    const existing = await prisma.notification.findFirst({ where: { userId: data.userId, type, link }, select: { id: true } })
    return { sent: false, skipped: existing ? "already_sent" : "dry_run", title, message, link, push }
  }

  const sent = await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`absentnotify|${data.userId}|${data.dateKey}`})::int8)`
      const existing = await tx.notification.findFirst({ where: { userId: data.userId, type, link }, select: { id: true } })
      if (existing) return false
      // Written through the shared helper (own connection, committed on return) while this
      // transaction still holds the lock — so a second run waiting on the lock finds the row.
      await createInAppNotification({ userId: data.userId, type, ...texts, link, push, dedupeKey: `absent-recorded|${data.userId}|${data.dateKey}` })
      return true
    },
    // The push is awaited inside; APNs can take a few seconds per device.
    { maxWait: 10_000, timeout: 30_000 },
  )
  return sent
    ? { sent: true, title, message, link, push }
    : { sent: false, skipped: "already_sent", title, message, link, push }
}

// ── Public methods ──────────────────────────────────────────────

/** Ping every BoD / Super Admin in the workspace that a staff member checked out OFFSITE (pending approval). */
const ATTENDANCE_TYPE_LABEL: Record<string, string> = {
  LEAVE: "Cuti",
  SICK: "Sakit",
  PERMIT: "Izin",
  DAY_OFF: "Day Off",
  RED_DATE: "Public Holiday",
}
const ATTENDANCE_TYPE_LABEL_EN: Record<string, string> = {
  LEAVE: "Leave",
  SICK: "Sick leave",
  PERMIT: "Permission",
  DAY_OFF: "Day off",
  RED_DATE: "Public holiday",
}

/**
 * Someone filed a leave/permit/sick/day-off request. The only alert used to be a WhatsApp
 * message (removed 12 Oct 2026), so with the bridge down approvers were told nothing at all and requests
 * sat in the queue unseen.
 *
 * Who gets told mirrors who may actually approve — and both come from the SAME resolver
 * (src/lib/attendance-approvers.ts): a staff member's manager from the approval chart, or the
 * BoD group when there is none. BoD are deliberately NOT told about requests that already have a
 * manager; they can still open Attendance and override.
 */
export async function notifyAttendanceRequestPending(requestId: string) {
  const req = await prisma.attendanceRequest.findUnique({
    where: { id: requestId },
    select: {
      type: true,
      status: true,
      reason: true,
      startDate: true,
      endDate: true,
      workspaceId: true,
      userId: true,
      user: { select: { name: true, email: true } },
    },
  })
  if (!req || req.status !== "PENDING") return

  // Bagan Approval menentukan siapa yang diberi tahu — satu sumber, dipakai juga oleh izin review.
  const { userIds: targets } = await resolveAttendanceApprovers(req.userId, req.workspaceId)
  if (!targets.length) return

  const typeLabel = ATTENDANCE_TYPE_LABEL[req.type] ?? req.type
  const typeLabelEn = ATTENDANCE_TYPE_LABEL_EN[req.type] ?? req.type
  const whoName = req.user?.name || req.user?.email || null
  const whenOf = (lang: NotifLang) => {
    const start = dayText(req.startDate, lang)
    const end = dayText(req.endDate, lang)
    return start === end ? start : `${start} – ${end}`
  }
  const reasonSuffix = req.reason ? ` — “${req.reason}”` : ""
  // Izin: the reviewer is told what the requester has left of day off in that period, the same number
  // the queue shows as `requesterDayOff`. A hint only — if it cannot be read, the notification still goes.
  let dayOffNote = ""
  let dayOffNoteEn = ""
  if (req.type === "PERMIT") {
    try {
      const periodKey = dayOffPeriodOf(req.startDate)
      const b = (await dayOffBalances(req.workspaceId, [{ userId: req.userId, periodKey }])).get(dayOffUsageKey(req.userId, periodKey))
      if (b) {
        dayOffNote = b.remaining > 0
          ? ` Day off-nya periode ini: sisa ${b.remaining} dari ${b.quota}.`
          : ` Day off-nya periode ini sudah habis (${b.quota}/${b.quota}).`
        dayOffNoteEn = b.remaining > 0
          ? ` Their day off this period: ${b.remaining} of ${b.quota} left.`
          : ` Their day off this period is used up (${b.quota}/${b.quota}).`
      }
    } catch (error) {
      log.error("day-off balance for izin notification failed", { error: String(error) })
    }
  }

  await Promise.all(
    targets.map((userId) =>
      // The name leads the title and the request's id rides in the link: on a lock screen the first
      // line is all anybody reads, and a tap has to land ON this request with Approve/Reject in
      // front of the reviewer — both clients resolve `?request=` (web RequestsSection, iOS
      // AttendanceRequestsCard) — not on the top of a list they then scroll.
      createInAppNotification({
        userId,
        type: "attendance_request_pending",
        ...bi(
          [`${whoName ?? "Someone"} requested ${typeLabelEn.toLowerCase()}`, `${whenOf("en")}${reasonSuffix}.${dayOffNoteEn} Approve or reject it in Attendance.`],
          [`${whoName ?? "Seseorang"} mengajukan ${typeLabel.toLowerCase()}`, `${whenOf("id")}${reasonSuffix}.${dayOffNote} Approve atau tolak di Attendance.`]
),
        link: `/attendance?request=${requestId}`,
        push: true,
      }).catch(() => null),
    ),
  )
}

export async function notifyOffsiteCheckoutPending(data: {
  workspaceId: string
  staffUserId: string
  staffName: string
  reason?: string | null
  /** The attendance record the check-out belongs to — what `?offsite=` opens on both clients. */
  recordId?: string | null
}) {
  // Jalur yang sama dengan request cuti/izin. Dulu blok ini hanya menyebut BoD, jadi manager
  // TIDAK PERNAH diberi tahu checkout luar kantor anak buahnya — padahal dialah yang menyetujuinya.
  const { userIds: approvers } = await resolveAttendanceApprovers(data.staffUserId, data.workspaceId)
  const reasonSuffix = data.reason ? ` — “${data.reason}”` : ""
  await Promise.all(
    approvers.map((userId) =>
      createInAppNotification({
        userId,
        type: "offsite_checkout_pending",
        ...bi(
          [`${data.staffName} checked out away from the office`, `Needs approval${reasonSuffix}. Approve or reject it in Attendance.`],
          [`${data.staffName} check-out di luar kantor`, `Perlu approval${reasonSuffix}. Approve atau tolak di Attendance.`]
),
        link: data.recordId ? `/attendance?offsite=${data.recordId}` : "/attendance",
        push: true,
      }).catch(() => null),
    ),
  )
}

export async function notifyTaskAssigned(data: {
  assigneeId: string
  taskId: string
  taskTitle: string
  projectName: string
  projectId: string
  assignedByName: string
  /** Who assigned. Nobody is notified about their own action (QA S-16/B13, 13 Oct 2026). */
  actorId?: string | null
}) {
  if (data.actorId && data.actorId === data.assigneeId) return
  // Skip if user has DND active
  if (await isUserDnd(data.assigneeId)) return

  const user = await prisma.user.findUnique({
    where: { id: data.assigneeId },
    select: { name: true, email: true },
  })
  if (!user) return

  const prefs = await getUserPrefs(data.assigneeId)

  // In-app notification
  await createInAppNotification({
    actorId: data.actorId,
    userId: data.assigneeId,
    type: "task_assigned",
    // The lock screen shows the title and little else; "Task Assigned" said nothing 1,193 times.
    ...bi(
      [`${data.assignedByName} assigned you: ${data.taskTitle}`, data.projectName ? `In ${data.projectName}` : `${data.assignedByName} assigned you "${data.taskTitle}"`],
      [`${data.assignedByName} menugaskan kamu: ${data.taskTitle}`, data.projectName ? `Di ${data.projectName}` : `${data.assignedByName} menugaskan kamu "${data.taskTitle}"`],
    ),
    taskId: data.taskId,
    projectId: data.projectId,
    link: `/projects/${data.projectId}/tasks/${data.taskId}`,
    push: prefs.taskAssigned,
  })

  if (!prefs.taskAssigned) return

  // Email
  if (prefs.emailEnabled) {
    const email = taskAssignedEmail({
      recipientName: user.name,
      taskTitle: data.taskTitle,
      taskId: data.taskId,
      projectName: data.projectName,
      assignedBy: data.assignedByName,
    })
    email.to = user.email
    await sendEmail(email)
  }
}

export async function notifyMention(data: {
  mentionedUserId: string
  mentionedByName: string
  /** Who did it (for the row's avatar). */
  actorId?: string | null
  taskId: string
  taskTitle: string
  commentSnippet: string
  projectId?: string
}) {
  if (data.actorId && data.actorId === data.mentionedUserId) return // nobody is notified about their own action
  // Skip if user has DND active
  if (await isUserDnd(data.mentionedUserId)) return

  const user = await prisma.user.findUnique({
    where: { id: data.mentionedUserId },
    select: { name: true, email: true },
  })
  if (!user) return

  const prefs = await getUserPrefs(data.mentionedUserId)

  await createInAppNotification({
    actorId: data.actorId,
    userId: data.mentionedUserId,
    type: "comment_mention",
    ...bi(
      [`${data.mentionedByName} mentioned you on: ${data.taskTitle}`, data.commentSnippet ? data.commentSnippet.slice(0, 140) : `${data.mentionedByName} mentioned you on "${data.taskTitle}"`],
      [`${data.mentionedByName} menyebut kamu di: ${data.taskTitle}`, data.commentSnippet ? data.commentSnippet.slice(0, 140) : `${data.mentionedByName} menyebut kamu di "${data.taskTitle}"`],
    ),
    taskId: data.taskId,
    projectId: data.projectId,
    link: data.projectId ? `/projects/${data.projectId}/tasks/${data.taskId}` : undefined,
    push: prefs.commentMention,
  })

  if (!prefs.commentMention) return

  if (prefs.emailEnabled) {
    const email = commentMentionEmail({
      recipientName: user.name,
      mentionedBy: data.mentionedByName,
      taskTitle: data.taskTitle,
      taskId: data.taskId,
      commentSnippet: data.commentSnippet,
    })
    email.to = user.email
    await sendEmail(email)
  }
}

/**
 * Someone @-mentioned a person in a doc / page body (block editor). In-app + push under the same
 * preference as comment mentions; no WhatsApp or email (a page is not a conversation). The link
 * opens the doc (web /docs/<id>; Android routes it; iOS shows it in the inbox).
 */
export async function notifyDocMention(data: {
  mentionedUserId: string
  mentionedByName: string
  docId: string
  docTitle: string
  snippet: string
  projectId?: string
}) {
  if (await isUserDnd(data.mentionedUserId)) return
  const prefs = await getUserPrefs(data.mentionedUserId)
  await createInAppNotification({
    userId: data.mentionedUserId,
    type: "doc_mention",
    ...bi(
      [`${data.mentionedByName} mentioned you in: ${data.docTitle || "Untitled"}`, data.snippet ? data.snippet.slice(0, 140) : `${data.mentionedByName} mentioned you in "${data.docTitle || "Untitled"}"`],
      [`${data.mentionedByName} menyebut kamu di: ${data.docTitle || "Tanpa judul"}`, data.snippet ? data.snippet.slice(0, 140) : `${data.mentionedByName} menyebut kamu di "${data.docTitle || "Tanpa judul"}"`],
    ),
    projectId: data.projectId,
    link: `/docs/${data.docId}`,
    push: prefs.commentMention,
    dedupeWindowMs: 60_000,
  })
}

/** A "Remind me" chip in a doc or task body came due (cron/block-reminders). In-app + push. */
export async function notifyBlockReminder(data: {
  userId: string
  title: string
  text: string
  link: string
  taskId?: string
  projectId?: string
  /** One notification per reminder row, so a retried send never shows twice. */
  dedupeKey?: string
}) {
  await createInAppNotification({
    userId: data.userId,
    type: "block_reminder",
    ...bi(
      [`Reminder: ${data.title || "Untitled"}`, data.text ? data.text.slice(0, 140) : data.title],
      [`Pengingat: ${data.title || "Tanpa judul"}`, data.text ? data.text.slice(0, 140) : data.title],
    ),
    taskId: data.taskId,
    projectId: data.projectId,
    link: data.link,
    push: true,
    dedupeKey: data.dedupeKey,
  })
}

// ── Threads (Feed) ──────────────────────────────────────────
// Feed mentions/comments reuse the `commentMention` preference (no new flag → no migration).
// No taskId is set (a postId isn't a Task); the link points at /threads?post=<id>.

/** aps.thread-id for new posts and mentions: they stack as one "Threads" group on the lock screen. */
const FEED_THREAD_ID = "feed"
const FEED_BODY_MAX = 180
/** What a push says about a post: its text, or "📷 Foto" for a photo with no words. */
export function feedPushBody(text: string, hasPhoto: boolean, max = FEED_BODY_MAX, lang: NotifLang = "id"): string {
  const clean = text.replace(/\s+/g, " ").trim()
  if (!clean) return hasPhoto ? (lang === "en" ? "📷 Photo" : "📷 Foto") : ""
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean
}

export async function notifyFeedMention(data: {
  mentionedUserId: string
  mentionedByName: string
  /** Who did it (for the row's avatar). */
  actorId?: string | null
  postId: string
  snippet: string
  /** The post's first PostImage id: its photo rides on the push like a new-post push's does. */
  imageId?: string | null
}) {
  if (data.actorId && data.actorId === data.mentionedUserId) return // nobody is notified about their own action
  if (await isUserDnd(data.mentionedUserId)) return
  const user = await prisma.user.findUnique({ where: { id: data.mentionedUserId }, select: { name: true } })
  if (!user) return
  const prefs = await getUserPrefs(data.mentionedUserId)
  const base = publicBaseUrl()
  const link = `/threads?post=${data.postId}`

  await createInAppNotification({
    actorId: data.actorId,
    userId: data.mentionedUserId,
    type: "feed_mention",
    ...bi(
      ["Mentioned on Threads", `${data.mentionedByName} mentioned you in a post`],
      ["Disebut di Threads", `${data.mentionedByName} menyebut kamu di sebuah post`],
    ),
    link,
    push: prefs.commentMention,
    pushThreadId: FEED_THREAD_ID,
    pushImage: pushImageUrl(data.imageId, base),
  })
}

/**
 * A new post on Threads, to everyone in the company (owner, 9 Oct 2026: "push notif untuk semua orang
 * yang ada di workspace Z Networks kalo ada orang yang bikin threads ... keliatan isi threads nya apa
 * dan kalo ada foto muncul di notif pas di teken lama").
 *
 * Audience = the members of the company workspace — the same people orgRoleOf lets read the feed —
 * minus the author, minus anyone offboarded, minus `skipUserIds` (the people @mentioned in the post,
 * who get their own "mentioned you" notification instead of two pushes for one post).
 *
 * Built for 50+ people per post, and run after the response (the caller does not await it): the
 * in-app rows go in with one createManyAndReturn per chunk instead of one INSERT per person, and the
 * pushes go through sendPushToUsers — one device query, one log line, the shared in-flight limiter.
 * Each person still gets their own row id on the push, so Android can mark it read on tap.
 *
 * Always delivered (owner, 9 Oct 2026: "post baru di threads selalu kasih notif ke semua orang di
 * workspace Z Networks dan gausah kasih switch mati"): neither the `commentMention` switch nor Do Not
 * Disturb holds this push back, and there is deliberately no "new posts" switch. Mentions, comments
 * and likes keep their preferences. No WhatsApp: a message per post per person would be spam.
 */
export async function notifyFeedPost(data: {
  postId: string
  authorId: string
  authorName: string
  text: string
  /** The first PostImage id, if the post has photos. */
  imageId?: string | null
  skipUserIds?: string[]
}) {
  const skip = new Set([data.authorId, ...(data.skipUserIds ?? [])])
  const members = await prisma.workspaceMember.findMany({
    where: { workspaceId: ORG_WORKSPACE_ID, user: { deactivatedAt: null } },
    select: { userId: true },
  })
  const recipients = [...new Set(members.map((m) => m.userId))].filter((id) => !skip.has(id))
  if (recipients.length === 0) return

  const link = `/threads?post=${data.postId}`
  const texts = bi(
    [`${data.authorName} posted on Threads`, feedPushBody(data.text, Boolean(data.imageId), FEED_BODY_MAX, "en") || "New post"],
    [`${data.authorName} posting di Threads`, feedPushBody(data.text, Boolean(data.imageId), FEED_BODY_MAX, "id") || "Post baru"],
  ).texts
  const langs = await recipientLangs(recipients)
  const textOf = (userId: string) => texts[langs.get(userId) ?? "en"]
  const image = pushImageUrl(data.imageId, publicBaseUrl())

  const CHUNK = 200
  for (let i = 0; i < recipients.length; i += CHUNK) {
    const ids = recipients.slice(i, i + CHUNK)
    const rows = await prisma.notification.createManyAndReturn({
      data: ids.map((userId) => ({ userId, type: "feed_post", ...textOf(userId), texts, link, actorId: data.authorId })),
    })
    for (const row of rows) emitNotification(row.userId, JSON.parse(JSON.stringify(row)))

    const items: Array<{ userId: string; payload: PushPayload }> = rows
      .map((row) => ({
        userId: row.userId,
        payload: { title: row.title, body: row.message, type: "feed_post", link, threadId: FEED_THREAD_ID, image, notificationId: row.id },
      }))
    await sendPushToUsers(items, "feed_post").catch((error) => log.error("feed post push failed", { error: String(error) }))
  }
}

// Likes already told, per (post, liker), for this process: a double-tap that lands as like-unlike-like
// inside the same second must not race the database check below into two notifications.
const recentLikeNotices = new Map<string, number>()

/**
 * "{name} liked your post" to the post's author (owner, 9 Oct 2026: "push notif pas gw like post
 * threads nya gmn ke org yg punya threads? ... biar kaya x/twitter").
 *
 * At most ONE per (post, liker), ever: liking, unliking and liking again must not ping the author
 * twice. There is no column for "who did this" on Notification, and adding one is a migration, so the
 * existing row is the marker: same recipient, type feed_like, the post's link, and the liker's name in
 * the title. (Caveats, accepted: a liker who renames themselves between the two likes, or an author
 * who deleted the first notification, can be told a second time.)
 */
export async function notifyFeedLike(data: {
  postId: string
  authorId: string
  likerId: string
  likerName: string
  postText: string
  hasPhoto: boolean
}) {
  if (data.authorId === data.likerId) return
  const key = `${data.postId}:${data.likerId}`
  const now = Date.now()
  if ((recentLikeNotices.get(key) ?? 0) > now - 60_000) return
  if (recentLikeNotices.size > 5000) recentLikeNotices.clear()
  recentLikeNotices.set(key, now)

  const link = `/threads?post=${data.postId}`
  const title = `${data.likerName} liked your post`
  // The marker: the liker as actor (rows since 13 Oct 2026), or their name in the English title (older rows).
  const already = await prisma.notification.findFirst({
    where: { userId: data.authorId, type: "feed_like", link, OR: [{ actorId: data.likerId }, { title }] },
    select: { id: true },
  })
  if (already) return

  const dnd = await isUserDnd(data.authorId)
  const prefs = await getUserPrefs(data.authorId)
  await createInAppNotification({
    actorId: data.likerId,
    userId: data.authorId,
    type: "feed_like",
    ...bi(
      [title, feedPushBody(data.postText, data.hasPhoto, 140, "en") || "Your post on Threads"],
      [`${data.likerName} menyukai post kamu`, feedPushBody(data.postText, data.hasPhoto, 140, "id") || "Post kamu di Threads"],
    ),
    link,
    push: !dnd && prefs.commentMention,
    // Likes on one post stack together, apart from new posts.
    pushThreadId: `feed:${data.postId}`,
  })
}

export async function notifyFeedComment(data: {
  recipientUserId: string
  commenterName: string
  /** Who did it (for the row's avatar). */
  actorId?: string | null
  postId: string
  snippet: string
  reason: "author" | "mention"
}) {
  if (data.actorId && data.actorId === data.recipientUserId) return // nobody is notified about their own action
  if (await isUserDnd(data.recipientUserId)) return
  const user = await prisma.user.findUnique({ where: { id: data.recipientUserId }, select: { name: true } })
  if (!user) return
  const prefs = await getUserPrefs(data.recipientUserId)
  const base = publicBaseUrl()
  const link = `/threads?post=${data.postId}`

  await createInAppNotification({
    actorId: data.actorId,
    userId: data.recipientUserId,
    type: "feed_comment",
    ...bi(
      [data.reason === "author" ? `${data.commenterName} commented on your post` : `${data.commenterName} mentioned you`, data.snippet ? data.snippet.slice(0, 140) : (data.reason === "author" ? "New comment on your post" : "Mentioned in a comment on Threads")],
      [data.reason === "author" ? `${data.commenterName} mengomentari post kamu` : `${data.commenterName} menyebut kamu`, data.snippet ? data.snippet.slice(0, 140) : (data.reason === "author" ? "Komentar baru di post kamu" : "Disebut di komentar Threads")],
    ),
    link,
    push: prefs.commentMention,
    pushThreadId: `feed:${data.postId}`,
  })
}

/// An announcement, delivered.
///
/// Until now posting one only wrote a row: the pop-up was picked up the next time somebody happened
/// to open NEXUS. For "wear a mask on the way in today" that is not a delay, it is a miss — the
/// person who most needed it reads it after they have already arrived.
/**
 * `repeatDay` (announcement-repeat cron, "YYYY-MM-DD" WIB): the notification of that day's repeat is stored and
 * pushed once per person even when two runs overlap. A first publish (a BoD action) passes none.
 */
export async function notifyAnnouncement(announcementId: string, opts: { repeatDay?: string } = {}) {
  const announcement = await prisma.announcement.findUnique({
    where: { id: announcementId },
    select: { id: true, title: true, body: true, active: true, targetUserIds: true, createdById: true, kind: true },
  })
  if (!announcement || !announcement.active) return
  // No relation on the model — `createdById` is a bare column — so the name is one extra lookup.
  const author = announcement.createdById
    ? (await prisma.user.findUnique({ where: { id: announcement.createdById }, select: { name: true } }))?.name?.trim() || null
    : null

  // Audience mirrors /api/announcements/active exactly — an empty target list means everyone. The
  // two must agree: a push nobody can then open, or a pop-up nobody was told about, is worse than
  // either alone.
  const audience = announcement.targetUserIds.length
    ? announcement.targetUserIds
    : (await prisma.workspaceMember.findMany({ select: { userId: true }, distinct: ["userId"] })).map((m) => m.userId)

  // The author is included. Excluding them read well — "they already know what they wrote" — and
  // was wrong in practice: the person who posts a company-wide notice is usually the one checking it
  // went out, and silence is indistinguishable from a broken feature. They also belong to the
  // company the notice is about.
  const recipients = [...new Set(audience)]

  const body = announcement.body.trim()
  const message = body.length > 160 ? `${body.slice(0, 157)}…` : body

  await Promise.allSettled(
    recipients.map((userId) =>
      // `?announcement=<id>` opens THIS announcement on tap even after it was dismissed — the
      // pop-up only ever shows unseen ones, so without the id a tapped push could land on nothing.
      createInAppNotification({
        userId,
        type: "announcement",
        // A personal warning or an SP must not look like a company notice on the lock screen.
        title: `${announcement.kind === "sp" ? "📄 SP" : announcement.kind === "warning" ? "⚠️" : "📣"} ${announcement.title}`,
        message: author ? `${author}: ${message}` : message,
        link: `/dashboard?announcement=${announcement.id}`,
        push: true,
        ...(opts.repeatDay ? { dedupeKey: `announcement-repeat|${announcement.id}|${userId}|${opts.repeatDay}` } : {}),
      }),
    ),
  )
}

export async function notifyDueSoon(data: {
  userId: string
  taskId: string
  taskTitle: string
  dueDate: string
  dueAt: string
  projectId?: string
  stage: "2d" | "1d" | "due"
}) {
  // Skip if user has DND active
  if (await isUserDnd(data.userId)) return

  const user = await prisma.user.findUnique({
    where: { id: data.userId },
    select: { name: true, email: true },
  })
  if (!user) return

  const prefs = await getUserPrefs(data.userId)
  const type = data.stage === "due" ? "task_due_now" : `task_due_${data.stage}`
  const texts = bi(
    [data.stage === "due" ? `Due now: ${data.taskTitle}` : data.stage === "1d" ? `Due tomorrow: ${data.taskTitle}` : `Due in 2 days: ${data.taskTitle}`,
      `"${data.taskTitle}" is due on ${data.dueAt ? dayText(new Date(data.dueAt), "en") : data.dueDate}`],
    [data.stage === "due" ? `Jatuh tempo sekarang: ${data.taskTitle}` : data.stage === "1d" ? `Jatuh tempo besok: ${data.taskTitle}` : `Jatuh tempo 2 hari lagi: ${data.taskTitle}`,
      `"${data.taskTitle}" jatuh tempo ${data.dueAt ? dayText(new Date(data.dueAt), "id") : data.dueDate}`],
  )

  const stored = await createInAppNotification({
    userId: data.userId,
    type,
    ...texts,
    taskId: data.taskId,
    projectId: data.projectId,
    link: `${data.projectId
      ? `/projects/${data.projectId}/tasks/${data.taskId}`
      : `/tasks/${data.taskId}`}?reminder=${data.stage}&due=${encodeURIComponent(data.dueAt)}`,
    push: prefs.taskDueSoon,
    // One per task, assignee, stage and due date: two overlapping due-check runs store (and email) it once.
    dedupeKey: `due-soon|${data.taskId}|${data.userId}|${data.stage}|${data.dueAt}`,
  })
  if (!stored) return

  if (!prefs.taskDueSoon) return

  if (prefs.emailEnabled) {
    const email = taskDueSoonEmail({
      recipientName: user.name,
      taskTitle: data.taskTitle,
      taskId: data.taskId,
      dueDate: data.dueDate,
    })
    email.to = user.email
    await sendEmail(email)
  }
}

export async function notifyProjectInvite(data: {
  userId: string
  projectId: string
  projectName: string
  invitedByName: string
  /** Who did it (for the row's avatar). */
  actorId?: string | null
  role: string
}) {
  if (data.actorId && data.actorId === data.userId) return // nobody is notified about their own action
  // Skip if user has DND active
  if (await isUserDnd(data.userId)) return

  const user = await prisma.user.findUnique({
    where: { id: data.userId },
    select: { name: true, email: true },
  })
  if (!user) return

  const prefs = await getUserPrefs(data.userId)

  await createInAppNotification({
    actorId: data.actorId,
    userId: data.userId,
    type: "project_invite",
    // Says the access level (Notion-style, 13 Oct 2026); the Owner reads "Full access", never "a lead".
    ...bi(
      [`${data.invitedByName} invited you to ${data.projectName}`, data.role === "LEAD" ? `You have Full access to "${data.projectName}".` : data.role === "GUEST" ? `You can comment in "${data.projectName}".` : data.role === "VIEWER" ? `You can view "${data.projectName}".` : `You can edit "${data.projectName}".`],
      [`${data.invitedByName} mengundang kamu ke ${data.projectName}`, data.role === "LEAD" ? `Kamu punya Akses penuh ke "${data.projectName}".` : data.role === "GUEST" ? `Kamu bisa berkomentar di "${data.projectName}".` : data.role === "VIEWER" ? `Kamu bisa melihat "${data.projectName}".` : `Kamu bisa mengedit "${data.projectName}".`],
    ),
    projectId: data.projectId,
    link: `/projects/${data.projectId}`,
    push: prefs.projectInvite,
  })

  if (!prefs.projectInvite) return

  if (prefs.emailEnabled) {
    const email = projectInviteEmail({
      recipientName: user.name,
      projectName: data.projectName,
      projectId: data.projectId,
      invitedBy: data.invitedByName,
      role: data.role,
    })
    email.to = user.email
    await sendEmail(email)
  }
}

/**
 * An invitation to join a workspace is waiting for this person's answer (security fix, owner 9 Dec 2026: an existing
 * account is no longer added without consent). The in-app row is always written, even under Do Not Disturb, because
 * the invitation does nothing until they see it and answer; DND and the projectInvite preference only silence the push.
 * The email is sent by the caller (POST /api/workspaces/members), which reports `emailSent` back to the inviter.
 */
export async function notifyWorkspaceInvitation(data: {
  userId: string
  invitationId: string
  workspaceName: string
  invitedByName: string
  actorId?: string | null
}) {
  if (data.actorId && data.actorId === data.userId) return null
  const dnd = await isUserDnd(data.userId)
  const prefs = await getUserPrefs(data.userId)
  return createInAppNotification({
    actorId: data.actorId,
    userId: data.userId,
    type: "workspace_invite",
    ...bi(
      [`${data.invitedByName} invited you to ${data.workspaceName}`, `Accept to join "${data.workspaceName}", or decline. Nothing changes until you answer.`],
      [`${data.invitedByName} mengundang kamu ke ${data.workspaceName}`, `Terima untuk bergabung ke "${data.workspaceName}", atau tolak. Tidak ada yang berubah sebelum kamu menjawab.`],
    ),
    link: `/invitations?id=${encodeURIComponent(data.invitationId)}`,
    push: !dnd && prefs.projectInvite,
    pushData: { invitationId: data.invitationId },
  })
}

const ROOM_EN: Record<string, string> = { "Ruang Meeting VIP": "VIP Meeting Room", "Ruang Meeting": "Meeting Room", Studio: "Studio" }
export const roomName = (room: string, lang: NotifLang) => (lang === "en" ? ROOM_EN[room] ?? room : room)

const HEALTH_WORD: Record<NotifLang, Record<string, string>> = {
  en: { ON_TRACK: "on track", AT_RISK: "at risk", OFF_TRACK: "off track", COMPLETED: "completed", ON_HOLD: "on hold" },
  id: { ON_TRACK: "sesuai rencana", AT_RISK: "berisiko", OFF_TRACK: "melenceng", COMPLETED: "selesai", ON_HOLD: "ditunda" },
}
const TASK_STATUS_WORD: Record<NotifLang, Record<string, string>> = {
  en: { TODO: "to do", IN_PROGRESS: "in progress", IN_REVIEW: "in review", DONE: "done", CANCELLED: "cancelled" },
  id: { TODO: "to do", IN_PROGRESS: "sedang dikerjakan", IN_REVIEW: "ditinjau", DONE: "selesai", CANCELLED: "dibatalkan" },
}

export async function notifyStatusUpdate(data: {
  projectId: string
  projectName: string
  updatedByName: string
  status: string
  summary: string
}) {
  const members = await prisma.projectMember.findMany({
    where: { projectId: data.projectId },
    include: { user: { select: { id: true, name: true, email: true } } },
  })

  const userIds = members.map((m) => m.userId)
  const [dndSet, prefsMap] = await Promise.all([
    getBatchDndStatus(userIds),
    getBatchPrefs(userIds),
  ])

  for (const member of members) {
    if (dndSet.has(member.userId)) continue

    const prefs = prefsMap.get(member.userId) ?? DEFAULT_PREFS

    await createInAppNotification({
      userId: member.userId,
      type: "status_update",
      ...bi(
        ["Status update", `${data.updatedByName} set "${data.projectName}" to ${HEALTH_WORD.en[data.status] ?? data.status}`],
        ["Update status", `${data.updatedByName} mengubah status "${data.projectName}" jadi ${HEALTH_WORD.id[data.status] ?? data.status}`],
      ),
      projectId: data.projectId,
      link: `/projects/${data.projectId}`,
      push: prefs.statusUpdate,
    })

    if (!prefs.statusUpdate) continue

    if (prefs.emailEnabled) {
      const email = statusUpdateEmail({
        recipientName: member.user.name,
        projectName: data.projectName,
        projectId: data.projectId,
        status: data.status,
        updatedBy: data.updatedByName,
        summary: data.summary,
      })
      email.to = member.user.email
      await sendEmail(email)
    }

  }
}

// Guards a double-submit of the SAME card — a double-tap on the board, or a request retried after it
// had already succeeded — not a fan-out. Deliberately short: anything longer starts eating real
// events, because a card genuinely moved done → todo → done inside the window would announce the
// retreat and then go silent on the recovery. Sized in seconds because that is the timescale of the
// only real repeat in the log (one task, two TODO→DONE rows seven seconds apart, 2026-08-18).
const SUBMISSION_STATUS_DEDUPE_MS = 60 * 1000

/**
 * Tell whoever filed a form submission that its status moved.
 *
 * "Pengajuan Saya" is driven by the status of the TASK linked to the submission, not by a field on
 * the submission itself - so the moment Finance drags that task to another column, the submitter's
 * board changes underneath them with nothing to announce it. Until now the only way to find out was
 * to open the app and look.
 *
 * Rides the existing `statusUpdate` preference rather than adding a column: that flag was written
 * for `notifyStatusUpdate`, which nothing has ever called, and "a status you care about changed" is
 * the same promise to the reader.
 *
 * NAME THE SUBMISSION, NOT THE FORM. This once quoted `form.name`, which every submission of one
 * form shares: when Finance cleared a column of nineteen different requests, the submitter got
 * nineteen byte-identical `moved "Pengajuan Finance PATS Entertainment" from todo to done` lines and
 * it read as one event repeating. The rows were real and distinct — nineteen tasks, nineteen
 * `ActivityLog` rows, one write each — so the defect was the wording, not the write path.
 */
export async function notifySubmissionStatus(data: {
  submitterId: string
  submissionId: string
  /**
   * What the submitter calls THIS submission: the linked task's title (e.g. "ZALEEFYA - QUEENBAR"),
   * which is exactly the label `GET /api/forms/my-submissions` puts on their card. Never the form's
   * name — that is shared by every submission of the form and makes distinct events indistinguishable.
   */
  subject: string
  fromStatus: string
  toStatus: string
  updatedByName: string
}) {
  if (await isUserDnd(data.submitterId)) return

  const prefs = await getUserPrefs(data.submitterId)
  const human = (s: string) => s.replace(/_/g, " ").toLowerCase()

  // Points at the submitter's own board, opened on THIS submission — `/submissions` reads it as
  // `?id=` and pops the detail drawer. Not the task: the submitter often has no access to the
  // project the task lives in, and `GET /api/forms/my-submissions/[submissionId]` is the one
  // endpoint that is scoped to them.
  await createInAppNotification({
    userId: data.submitterId,
    type: "submission_status",
    ...bi(
      ["Submission update", `${data.updatedByName} moved "${data.subject}" from ${TASK_STATUS_WORD.en[data.fromStatus] ?? human(data.fromStatus)} to ${TASK_STATUS_WORD.en[data.toStatus] ?? human(data.toStatus)}`],
      ["Update pengajuan", `${data.updatedByName} memindahkan "${data.subject}" dari ${TASK_STATUS_WORD.id[data.fromStatus] ?? human(data.fromStatus)} ke ${TASK_STATUS_WORD.id[data.toStatus] ?? human(data.toStatus)}`],
    ),
    link: `/submissions?id=${data.submissionId}`,
    push: prefs.statusUpdate,
    dedupeWindowMs: SUBMISSION_STATUS_DEDUPE_MS,
  })
}

/**
 * Your streak is about to lapse.
 *
 * Sent late in the day, and only to people who actually have something to lose (currentStreak > 0)
 * and haven't done anything today. Anyone at zero gets nothing: nagging someone about a streak they
 * are not on is how a notification channel earns itself a mute.
 */
export async function notifyStreakAtRisk(data: { userId: string; currentStreak: number; dedupeKey?: string }) {
  if (await isUserDnd(data.userId)) return
  const prefs = await getUserPrefs(data.userId)
  await createInAppNotification({
    userId: data.userId,
    type: "streak_at_risk",
    dedupeKey: data.dedupeKey,
    ...bi(
      ["Your streak ends at midnight", `${data.currentStreak} day${data.currentStreak === 1 ? "" : "s"} on the line — finish something today to keep it.`],
      ["Streak kamu putus tengah malam", `${data.currentStreak} hari dipertaruhkan — selesaikan sesuatu hari ini supaya tetap jalan.`],
    ),
    link: "/my-tasks",
    push: prefs.statusUpdate,
  })
}

/**
 * One day of allowance left this month.
 *
 * Fires once per month per kind, at the point where the next request is the last one. Earlier than
 * that is noise; later is useless.
 */
export async function notifyQuotaLow(data: {
  userId: string
  kind: "dayoff" | "red_date"
  remaining: number
  quota: number
  dedupeKey?: string
}) {
  if (await isUserDnd(data.userId)) return
  const prefs = await getUserPrefs(data.userId)
  const label = data.kind === "dayoff" ? "day-off" : "public-holiday"
  await createInAppNotification({
    userId: data.userId,
    dedupeKey: data.dedupeKey,
    type: data.kind === "dayoff" ? "dayoff_quota_low" : "red_date_quota_low",
    ...bi(
      [`${data.remaining} ${label} day left`, `You've used ${data.quota - data.remaining} of ${data.quota} this month.`],
      [`Sisa ${data.remaining} ${data.kind === "dayoff" ? "day off" : "jatah tanggal merah"}`, `Kamu sudah pakai ${data.quota - data.remaining} dari ${data.quota} bulan ini.`],
    ),
    link: "/attendance",
    push: prefs.statusUpdate,
  })
}

/** A room booking starts shortly. Only the person who booked it is told. */
export async function notifyBookingSoon(data: {
  userId: string
  bookingId: string
  room: string
  title: string
  minutes: number
}) {
  if (await isUserDnd(data.userId)) return
  const prefs = await getUserPrefs(data.userId)
  await createInAppNotification({
    userId: data.userId,
    type: "booking_soon",
    ...bi(
      [`${roomName(data.room, "en")} in ${data.minutes} min`, data.title],
      [`${roomName(data.room, "id")} ${data.minutes} menit lagi`, data.title],
    ),
    // Doubles as the de-dupe key: one reminder per booking, forever (booking-reminder matches
    // `link contains <id>`, so reminders sent with the old /master-calendar link still count). Room
    // Booking is its own screen now; the Calendar no longer shows bookings.
    link: `/room-booking?booking=${data.bookingId}`,
    push: prefs.statusUpdate,
    dedupeKey: `booking-soon|${data.bookingId}|${data.userId}`,
  })
}

/** A quest is finished but the XP is still sitting there uncollected. */
export async function notifyQuestClaimable(data: {
  userId: string
  questKey: string
  periodKey: string
  title: string
}) {
  if (await isUserDnd(data.userId)) return
  const prefs = await getUserPrefs(data.userId)
  await createInAppNotification({
    userId: data.userId,
    type: "quest_claimable",
    ...bi(
      ["Quest ready to claim", `"${data.title}" is done — collect the XP before the week resets.`],
      ["Quest siap diklaim", `"${data.title}" sudah selesai — ambil XP-nya sebelum minggu ini reset.`],
    ),
    // The key doubles as the de-dupe marker: one nudge per quest per period.
    link: `/dashboard?quest=${data.questKey}:${data.periodKey}`,
    push: prefs.statusUpdate,
    dedupeKey: `quest-claimable|${data.userId}|${data.questKey}:${data.periodKey}`,
  })
}

export async function notifyTaskCompleted(data: {
  taskId: string
  taskTitle: string
  projectId: string
  projectName: string
  completedByName: string
  completedById: string
}) {
  const [assignees, followers] = await Promise.all([
    prisma.taskAssignee.findMany({ where: { taskId: data.taskId }, select: { userId: true } }),
    prisma.taskFollower.findMany({ where: { taskId: data.taskId }, select: { userId: true } }),
  ])

  const recipientIds = new Set<string>()
  for (const a of assignees) recipientIds.add(a.userId)
  for (const f of followers) recipientIds.add(f.userId)
  recipientIds.delete(data.completedById)

  const userIds = Array.from(recipientIds)
  const dndSet = await getBatchDndStatus(userIds)

  for (const userId of userIds) {
    if (dndSet.has(userId)) continue

    await createInAppNotification({
      actorId: data.completedById,
      userId,
      type: "task_completed",
      ...bi(
        [`${data.completedByName} completed: ${data.taskTitle}`, data.projectName ? `In ${data.projectName}` : `${data.completedByName} completed "${data.taskTitle}"`],
        [`${data.completedByName} menyelesaikan: ${data.taskTitle}`, data.projectName ? `Di ${data.projectName}` : `${data.completedByName} menyelesaikan "${data.taskTitle}"`],
      ),
      taskId: data.taskId,
      projectId: data.projectId,
      link: `/projects/${data.projectId}/tasks/${data.taskId}`,
      push: true,
    })
  }
}

/**
 * "Send notification" of a project automation (12 Oct 2026). Respects each recipient like the other task
 * notifications: Do Not Disturb (dndUntil) = nothing at all; the "Automation notifications" preference off
 * = the in-app row only, no push. Offboarded recipients are skipped by createInAppNotification.
 */
export async function notifyAutomation(data: {
  userIds: string[]
  title: string
  message: string
  taskId?: string
  projectId: string
  link: string
}): Promise<{ sent: number; dnd: number; noPush: number }> {
  const dndSet = await getBatchDndStatus(data.userIds)
  let sent = 0
  let noPush = 0
  for (const userId of data.userIds) {
    if (dndSet.has(userId)) continue
    const prefs = await getUserPrefs(userId)
    if (!prefs.automation) noPush++
    const row = await createInAppNotification({
      userId, type: "automation", title: data.title, message: data.message,
      taskId: data.taskId, projectId: data.projectId, link: data.link,
      push: prefs.automation,
    })
    if (row) sent++
  }
  return { sent, dnd: dndSet.size, noPush }
}

export async function notifyCommentAdded(data: {
  taskId: string
  taskTitle: string
  projectId: string
  commentByName: string
  commentById: string
  commentSnippet: string
}) {
  const [assignees, followers] = await Promise.all([
    prisma.taskAssignee.findMany({ where: { taskId: data.taskId }, select: { userId: true } }),
    prisma.taskFollower.findMany({ where: { taskId: data.taskId }, select: { userId: true } }),
  ])

  const recipientIds = new Set<string>()
  for (const a of assignees) recipientIds.add(a.userId)
  for (const f of followers) recipientIds.add(f.userId)
  recipientIds.delete(data.commentById)

  const userIds = Array.from(recipientIds)
  const dndSet = await getBatchDndStatus(userIds)

  for (const userId of userIds) {
    if (dndSet.has(userId)) continue

    await createInAppNotification({
      actorId: data.commentById,
      userId,
      type: "comment_added",
      ...bi(
        [`${data.commentByName} commented on: ${data.taskTitle}`, data.commentSnippet ? data.commentSnippet.slice(0, 140) : `${data.commentByName} commented on "${data.taskTitle}"`],
        [`${data.commentByName} berkomentar di: ${data.taskTitle}`, data.commentSnippet ? data.commentSnippet.slice(0, 140) : `${data.commentByName} berkomentar di "${data.taskTitle}"`],
      ),
      taskId: data.taskId,
      projectId: data.projectId,
      link: `/projects/${data.projectId}/tasks/${data.taskId}`,
      push: true,
    })
  }
}

// ── Due-soon checker (call from API or cron) ────────────────────

export async function checkDueSoonTasks() {
  const now = new Date()
  const inTwoDays = new Date(now.getTime() + 48 * 60 * 60 * 1000)
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000)

  const tasks = await prisma.task.findMany({
    where: {
      dueDate: { gte: thirtyDaysAgo, lte: inTwoDays },
      status: { in: ["TODO", "IN_PROGRESS", "IN_REVIEW"] },
    },
    include: {
      assignees: { include: { user: true } },
      taskList: { select: { projectId: true } },
    },
  })

  for (const task of tasks) {
    const hoursLeft = (task.dueDate!.getTime() - now.getTime()) / 3_600_000
    const stage: "2d" | "1d" | "due" = hoursLeft <= 0 ? "due" : hoursLeft <= 24 ? "1d" : "2d"
    const type = stage === "due" ? "task_due_now" : `task_due_${stage}`
    const dueAt = task.dueDate!.toISOString()
    for (const assignee of task.assignees) {
      const existing = await prisma.notification.findFirst({
        where: {
          userId: assignee.userId,
          taskId: task.id,
          type,
          link: { contains: encodeURIComponent(dueAt) },
        },
      })
      if (existing) continue

      await notifyDueSoon({
        userId: assignee.userId,
        taskId: task.id,
        taskTitle: task.title,
        projectId: task.taskList.projectId,
        stage,
        dueAt,
        dueDate: task.dueDate!.toLocaleDateString("en-US", {
          month: "short",
          day: "numeric",
          year: "numeric",
        }),
      })
    }
  }
}

// ── Complaint & Escalation channel ───────────────────────────────────────────────

/** Who a ticket is from, the way a BoD sees it: the reporter's name. There are no anonymous tickets (owner,
 *  16 Oct 2026: the mode was never offered and is gone; the Complaint.anonymous column is no longer read). */
async function complaintHeadline(complaintId: string) {
  const c = await prisma.complaint.findUnique({
    where: { id: complaintId },
    select: { subject: true, reporter: { select: { name: true, email: true } } },
  })
  if (!c) return null
  const reporter = c.reporter?.name || c.reporter?.email || "Seseorang"
  const reporterEn = c.reporter?.name || c.reporter?.email || "Someone"
  return { subject: c.subject, reporter, reporterEn }
}

export async function notifyComplaintFiled(data: { workspaceId: string; complaintId: string; categoryLabel: string; categoryLabelEn?: string }) {
  const bod = await prisma.workspaceMember.findMany({
    where: { workspaceId: data.workspaceId, role: { in: ["BOD", "ONE_ABOVE_ALL"] } },
    select: { userId: true },
  })
  const head = await complaintHeadline(data.complaintId)
  await Promise.allSettled(
    bod.map((b) =>
      createInAppNotification({
        userId: b.userId,
        type: "complaint_filed",
        ...bi(
          [head ? `New ticket from ${head.reporterEn}` : "A new ticket came in", head ? `${head.subject} · ${data.categoryLabelEn ?? data.categoryLabel}` : `Category: ${data.categoryLabelEn ?? data.categoryLabel}. Open it to respond.`],
          [head ? `Tiket baru dari ${head.reporter}` : "Keluhan baru masuk", head ? `${head.subject} · ${data.categoryLabel}` : `Kategori: ${data.categoryLabel}. Buka untuk menanggapi.`]
),
        link: `/complaints?id=${data.complaintId}`,
        push: true,
      }),
    ),
  )
}

/** A reply landed in a complaint thread → ping the other side (BoD reply → reporter; reporter reply → BoD). */
export async function notifyComplaintReply(data: { complaintId: string; workspaceId: string; reporterId: string; fromReviewer: boolean; replierId: string; byGideon?: boolean; preview?: string | null }) {
  const head = await complaintHeadline(data.complaintId)
  const subject = head ? `“${head.subject}”` : "tiket"
  const subjectEn = head ? `“${head.subject}”` : "your ticket"
  const snippet = data.preview?.trim() ? ` — ${data.preview.trim().length > 120 ? data.preview.trim().slice(0, 117) + "…" : data.preview.trim()}` : ""
  const link = `/complaints?id=${data.complaintId}`
  if (data.fromReviewer) {
    const replier = data.byGideon ? "GIDEON" : ((await prisma.user.findUnique({ where: { id: data.replierId }, select: { name: true } }))?.name || "BoD")
    // BoD (or GIDEON) replied → tell the reporter (the reporter isn't anonymous to themselves).
    // Until 16 Sep 2026 none of the ticket notifications were pushed — the row appeared in the
    // in-app bell and nowhere else, so an answered ticket looked identical to an ignored one on a
    // phone in a pocket.
    await createInAppNotification({
      actorId: data.byGideon ? null : data.replierId,
      userId: data.reporterId,
      type: "complaint_reply",
      ...bi(
        [`${replier} replied to your ticket`, data.byGideon
          ? `${subjectEn}: GIDEON checked the data and answered. If it proposed something, it now waits for a BoD decision.`
          : `${subjectEn}${snippet || " — open it to read the reply."}`],
        [`${replier} membalas tiket kamu`, data.byGideon
          ? `${subject}: GIDEON sudah mengecek datanya dan menjawab. Kalau ada usulan, tinggal menunggu keputusan BoD.`
          : `${subject}${snippet || " — buka untuk membaca balasannya."}`]
),
      link,
      push: true,
    }).catch(() => null)
  } else {
    // Reporter replied → tell every BoD (except whoever just posted, if a BoD somehow filed it).
    const bod = await prisma.workspaceMember.findMany({
      where: { workspaceId: data.workspaceId, role: { in: ["BOD", "ONE_ABOVE_ALL"] }, userId: { not: data.replierId } },
      select: { userId: true },
    })
    await Promise.allSettled(
      bod.map((b) =>
        createInAppNotification({
          actorId: data.byGideon ? null : data.replierId,
          userId: b.userId,
          type: "complaint_reply",
          ...bi(
            [`${head?.reporterEn ?? "The reporter"} replied on a ticket`, `${head ? subject : "A ticket"}${snippet || " — open it to respond."}`],
            [`${head?.reporter ?? "Pelapor"} membalas tiket`, `${subject}${snippet || " — buka untuk menanggapi."}`]
),
          link,
          push: true,
        }),
      ),
    )
  }
}

/** A complaint's status changed → tell the reporter. */
export async function notifyComplaintStatus(data: { reporterId: string; complaintId: string; status: string; detail?: string; detailEn?: string }) {
  const label: Record<string, string> = {
    OPEN: "dibuka kembali", AWAITING_DECISION: "nunggu keputusan BoD",
    IN_REVIEW: "lagi ditangani BoD", RESOLVED: "selesai", CLOSED: "ditutup",
  }
  const labelEn: Record<string, string> = {
    OPEN: "was reopened", AWAITING_DECISION: "is waiting for a BoD decision",
    IN_REVIEW: "is being handled by the BoD", RESOLVED: "is resolved", CLOSED: "was closed",
  }
  const head = await complaintHeadline(data.complaintId)
  const subject = head ? `“${head.subject}”` : "kamu"
  const subjectEn = head ? `“${head.subject}”` : ""
  await createInAppNotification({
    userId: data.reporterId,
    type: "complaint_status",
    ...bi(
      [data.status === "RESOLVED" ? `Ticket ${subjectEn} resolved ✓`.replace("  ", " ") : `Ticket update ${subjectEn}`.trim(), data.detailEn ?? `Your ticket ${subjectEn} ${labelEn[data.status] ?? data.status.toLowerCase()}.`.replace("  ", " ")],
      [data.status === "RESOLVED" ? `Tiket ${subject} selesai ✓` : `Update tiket ${subject}`, data.detail ? `${data.detail}` : `Tiket ${subject} ${label[data.status] ?? data.status}.`]
),
    link: `/complaints?id=${data.complaintId}`,
    push: true,
  }).catch(() => null)
}

/**
 * A new Legal request (owner, 14 Oct 2026): every Legal member gets it in-app and as a push, opened on the
 * request on the Legal board. The requester is left out when they are a Legal member themselves.
 */
export async function notifyLegalRequestNew(data: {
  requestId: string
  memberIds: string[]
  requesterId: string
  requesterName: string
  subject: string
  companyName: string
}) {
  const link = `/legal?tab=requests&request=${data.requestId}`
  await Promise.allSettled(
    data.memberIds
      .filter((id) => id !== data.requesterId)
      .map((userId) =>
        createInAppNotification({
          userId,
          actorId: data.requesterId,
          type: "legal_request_new",
          ...bi(
            [`New legal request from ${data.requesterName}`, `${data.subject} · ${data.companyName}`],
            [`Permintaan legal baru dari ${data.requesterName}`, `${data.subject} · ${data.companyName}`],
          ),
          link,
          push: true,
        }),
      ),
  )
}

/**
 * A Legal request reached a stage the requester is told about (in progress, revision, final, signed,
 * rejected). Opens their own request in My Submissions — the one place they can see it.
 */
export async function notifyLegalRequestStage(data: {
  requesterId: string
  requestId: string
  subject: string
  stage: "IN_PROGRESS" | "REVISION" | "FINAL" | "SIGNED" | "REJECTED"
  reason?: string | null
  actorId?: string | null
}) {
  if (await isUserDnd(data.requesterId)) return
  const prefs = await getUserPrefs(data.requesterId)
  const s = `“${data.subject}”`
  const reason = (data.reason ?? "").trim()
  const short = reason.length > 140 ? `${reason.slice(0, 137)}…` : reason
  const texts: Record<typeof data.stage, ReturnType<typeof bi>> = {
    IN_PROGRESS: bi(["Legal is working on your request", `${s} is in progress.`], ["Legal sedang mengerjakan permintaanmu", `${s} sedang dikerjakan.`]),
    REVISION: bi(["Your legal document was revised", `${s} has a new revision.`], ["Dokumen legalmu direvisi", `${s} punya revisi baru.`]),
    FINAL: bi(["Your legal document is final", `${s} is final. Download it from My Submissions.`], ["Dokumen legalmu sudah final", `${s} sudah final. Unduh di Pengajuan Saya.`]),
    SIGNED: bi(["Your legal document is signed", `${s} is signed. Download it from My Submissions.`], ["Dokumen legalmu sudah ditandatangani", `${s} sudah ditandatangani. Unduh di Pengajuan Saya.`]),
    REJECTED: bi(["Your legal request was declined", short ? `${s}: ${short}` : `${s} was declined.`], ["Permintaan legalmu ditolak", short ? `${s}: ${short}` : `${s} ditolak.`]),
  }
  await createInAppNotification({
    userId: data.requesterId,
    actorId: data.actorId ?? null,
    type: "legal_request_status",
    ...texts[data.stage],
    link: `/submissions?legal=${data.requestId}`,
    push: data.stage === "REJECTED" || data.stage === "FINAL" || data.stage === "SIGNED" ? true : prefs.statusUpdate,
    dedupeWindowMs: SUBMISSION_STATUS_DEDUPE_MS,
  })
}

/**
 * A print to the office printer ended (owner, 18 Nov 2026: "a pop-up when the print is out"): the bell, the web toast
 * (socket) and a push to the phone, linking to the Print page. Once per job: lib/print/service.ts calls this only
 * from the update that moved the job to done/failed, and the dedupe key stops a second caller anyway.
 */
export async function notifyPrintFinished(data: { userId: string; printJobId: string; title: string; ok: boolean; reason?: string | null }) {
  const name = data.title.length > 80 ? `${data.title.slice(0, 79)}…` : data.title
  const texts = data.ok
    ? bi(["Your print is ready", `${name}: pick it up at the printer.`], ["Print selesai", `${name}: ambil di printer.`])
    : bi(["Print failed", `${name}${data.reason ? `: ${data.reason}` : ""}`], ["Print gagal", `${name}${data.reason ? `: ${data.reason}` : ""}`])
  await createInAppNotification({
    userId: data.userId,
    type: data.ok ? "print_done" : "print_failed",
    ...texts,
    link: `/print?job=${data.printJobId}`,
    push: !(await isUserDnd(data.userId)),
    pushThreadId: "print",
    dedupeKey: `print-finished|${data.printJobId}`,
  })
}
