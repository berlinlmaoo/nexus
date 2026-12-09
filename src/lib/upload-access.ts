import prisma from "@/lib/prisma"
import { reportableUserIds } from "@/lib/attendance-approvers"
import { isBodPlus } from "@/lib/complaints"

/**
 * Who may load an attendance or complaint file through /api/files. Until now any signed-in account
 * with the URL could: a check-in selfie, a sick note, a complaint's evidence photo. A file is readable
 * only through the row that carries it, under that row's own read rule; a file no row carries is
 * nobody's (the route answers 404).
 *
 *   attendance/<name>           AttendanceRecord check-in / check-out selfie
 *   attendance/requests/<name>  AttendanceRequest supporting document, or a record's correction evidence
 *   complaints/<name>           Complaint evidence (legacy column or ComplaintAttachment)
 */

export const ATTENDANCE_FILE_PREFIX = "/api/files/attendance/"
export const COMPLAINT_FILE_PREFIX = "/api/files/complaints/"

// Attendance file names start with `<kind>-<userId>-` (check-in, check-out, request, override). That id
// only narrows the lookup to the owner's rows (the userId index); the URL itself must still match a row,
// so a wrong or forged id finds nothing and the lookup falls back to the plain URL match.
const OWNER_HINT_RE = /^(?:checkin|checkout|request|override)-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-/i

type AttendanceOwner = { userId: string; workspaceId: string }

async function attendanceRowFor(url: string, userId?: string): Promise<AttendanceOwner | null> {
  const select = { userId: true, workspaceId: true } as const
  const byUser = userId ? { userId } : {}
  const record = await prisma.attendanceRecord.findFirst({
    where: { ...byUser, OR: [{ checkInPhotoUrl: url }, { checkOutPhotoUrl: url }, { correctionEvidenceUrl: url }] },
    select,
  })
  if (record) return record
  return prisma.attendanceRequest.findFirst({ where: { ...byUser, supportingDocumentUrl: url }, select })
}

/** The person and workspace an attendance file belongs to, or null when no record or request carries it. */
export async function attendanceFileOwner(url: string): Promise<AttendanceOwner | null> {
  if (!url.startsWith(ATTENDANCE_FILE_PREFIX)) return null
  const name = url.slice(url.lastIndexOf("/") + 1)
  const hint = OWNER_HINT_RE.exec(name)?.[1]
  if (hint) {
    const hit = await attendanceRowFor(url, hint)
    if (hit) return hit
  }
  return attendanceRowFor(url)
}

/**
 * The read rule of the attendance record itself (GET /api/attendance/records/[recordId]/trail,
 * /api/members/[userId]/record): the person it belongs to, or a viewer whose attendance scope
 * (reportableUserIds: BoD / One Above All / Staff Management the whole workspace, a manager their
 * direct reports) covers that person in that workspace.
 */
export async function canReadAttendanceFile(viewerId: string, url: string): Promise<boolean> {
  const owner = await attendanceFileOwner(url)
  if (!owner) return false
  if (owner.userId === viewerId) return true
  const scope = await reportableUserIds(viewerId, { attendance: true })
  return scope.workspaceId === owner.workspaceId && scope.userIds.includes(owner.userId)
}

/**
 * The read rule of GET /api/complaints/[id]: a member of the complaint's workspace who is its
 * reporter or a BoD / One Above All there.
 */
export async function canReadComplaintFile(viewerId: string, url: string): Promise<boolean> {
  if (!url.startsWith(COMPLAINT_FILE_PREFIX)) return false
  const complaint = await prisma.complaint.findFirst({
    where: { OR: [{ evidenceUrl: url }, { attachments: { some: { url } } }] },
    select: { reporterId: true, workspaceId: true },
  })
  if (!complaint) return false
  const member = await prisma.workspaceMember.findUnique({
    where: { userId_workspaceId: { userId: viewerId, workspaceId: complaint.workspaceId } },
    select: { role: true },
  })
  if (!member) return false
  return complaint.reporterId === viewerId || isBodPlus(member.role)
}
