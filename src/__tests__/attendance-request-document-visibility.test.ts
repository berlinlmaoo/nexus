import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// The attendance history board and the day-off list show a request's supporting document link only to
// who may read that request (lib/upload-access.ts attendanceRequestReader, the GET /api/attendance/requests
// rule). A BoD sees the whole board but reads requests only in their own approval tree: outside it the
// entry is still there, without the link.

const session = { current: null as null | { user: { id: string } } }
vi.mock('@/lib/auth', () => ({ auth: vi.fn(async () => session.current) }))
vi.mock('@/lib/former-recaps', () => ({ formerMembersOf: vi.fn(async () => []), isExemptRole: (r: string) => r === 'BOD' || r === 'ONE_ABOVE_ALL' }))
vi.mock('@/lib/holidays', () => ({ getHolidayKeys: vi.fn(async () => new Set<string>()) }))
vi.mock('@/lib/attendance-absence', async (orig) => ({
  ...(await orig<typeof import('@/lib/attendance-absence')>()),
  getOutageDateKeysForRange: vi.fn(async () => new Set<string>()),
}))
vi.mock('@/lib/day-off-usage', async (orig) => ({
  ...(await orig<typeof import('@/lib/day-off-usage')>()),
  dayOffQuotaByUser: vi.fn(async () => new Map()),
  effectiveDayOffQuotas: vi.fn(async () => new Map()),
}))
vi.mock('@/lib/attendance-score', () => ({ attendanceOwedFor: vi.fn(async () => new Map()) }))
vi.mock('@/lib/attendance-board', async (orig) => ({
  ...(await orig<typeof import('@/lib/attendance-board')>()),
  offboardedUserIdsAmong: vi.fn(async () => new Set<string>()),
}))
vi.mock('@/lib/attendance-system-note', () => ({ attendanceNoteLang: vi.fn(async () => 'en'), attendanceSystemNote: (s: string) => s }))

const EMP = '0190b000-0000-7000-8000-000000000001' // filed the request
const MGR = '0190b000-0000-7000-8000-000000000002' // EMP's approver
const BOD = '0190b000-0000-7000-8000-000000000003' // BoD at the top of EMP's tree
const BOD_OTHER_TREE = '0190b000-0000-7000-8000-000000000004' // BoD, EMP not in their tree

const DOC_URL = `/api/files/attendance/requests/request-${EMP}-6f1c1a52-8a0b-4b7e-9d43-2f0c8c1d7e11.pdf`
const ws = { id: 'ws-1', name: 'ws-1', slug: 'ws-1' }
const user = (id: string) => ({ id, name: id, email: `${id}@example.test`, avatar: null, createdAt: new Date(0) })
const MEMBERS = [
  { userId: EMP, role: 'STAFF', approverId: MGR },
  { userId: MGR, role: 'MANAGER', approverId: BOD },
  { userId: BOD, role: 'BOD', approverId: null },
  { userId: BOD_OTHER_TREE, role: 'BOD', approverId: null },
].map((m) => ({ ...m, workspaceId: 'ws-1', attendanceViewAll: false, dayOffQuota: null, joinedAt: new Date(0), workspace: ws, user: user(m.userId) }))

const requestRow = (type: 'SICK' | 'DAY_OFF') => ({
  id: `req-${type}`, userId: EMP, workspaceId: 'ws-1', teamId: null, team: null, type, status: 'APPROVED',
  // One day each, on different days: the board keeps one entry per person per day.
  startDate: new Date(type === 'SICK' ? '2026-11-10T00:00:00.000Z' : '2026-11-11T00:00:00.000Z'),
  endDate: new Date(type === 'SICK' ? '2026-11-10T00:00:00.000Z' : '2026-11-11T00:00:00.000Z'),
  reason: 'Sakit', reviewNote: null, approvalSource: 'DIRECT_MANAGER', reviewedAt: new Date('2026-11-09T00:00:00.000Z'),
  reviewedById: MGR, reviewedBy: { id: MGR, name: MGR, email: 'm@example.test' }, user: user(EMP),
  supportingDocumentUrl: DOC_URL, supportingDocumentName: 'surat-dokter.pdf', evidenceMissing: false,
  createdAt: new Date('2026-11-09T00:00:00.000Z'), updatedAt: new Date('2026-11-09T00:00:00.000Z'),
})

type Where = Record<string, unknown>
const userMatches = (userId: string, cond: unknown) => {
  if (cond === undefined) return true
  if (typeof cond === 'string') return userId === cond
  const c = cond as { in?: string[]; notIn?: string[]; not?: string }
  if (c.in) return c.in.includes(userId)
  if (c.notIn) return !c.notIn.includes(userId)
  if (c.not) return userId !== c.not
  return true
}
const memberMatches = (m: (typeof MEMBERS)[number], where: Where) =>
  userMatches(m.userId, where.userId) &&
  (where.workspaceId === undefined || where.workspaceId === m.workspaceId) &&
  (where.approverId === undefined || where.approverId === m.approverId) &&
  (where.role === undefined || (typeof where.role === 'string' ? where.role === m.role : (where.role as { in: string[] }).in.includes(m.role)))

vi.mock('@/lib/prisma', () => {
  const prismaMock = {
    $transaction: vi.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
    user: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => user(where.id)) },
    workspaceMember: {
      findFirst: vi.fn(async ({ where }: { where: Where }) => MEMBERS.find((m) => memberMatches(m, where)) ?? null),
      findUnique: vi.fn(async ({ where }: { where: { userId_workspaceId: { userId: string; workspaceId: string } } }) =>
        MEMBERS.find((m) => m.userId === where.userId_workspaceId.userId && m.workspaceId === where.userId_workspaceId.workspaceId) ?? null),
      findMany: vi.fn(async ({ where }: { where: Where }) => MEMBERS.filter((m) => memberMatches(m, where))),
    },
    attendanceRecord: { findMany: vi.fn(async () => []) },
    attendanceRequest: {
      findMany: vi.fn(async ({ where }: { where: Where }) =>
        [requestRow('SICK'), requestRow('DAY_OFF')].filter((r) => userMatches(r.userId, where.userId) && (where.type === undefined || where.type === r.type))),
    },
    officeLocation: { findMany: vi.fn(async () => []) },
    attendanceHoliday: { findMany: vi.fn(async () => []) },
  }
  return { default: prismaMock }
})

import { GET as historyGET } from '@/app/api/attendance/history/route'
import { GET as dayoffsGET } from '@/app/api/attendance/dayoffs/route'

type BoardRow = { recordKind: string; requestType: string | null; hasSupportingDocument: boolean; supportingDocumentUrl: string | null; supportingDocumentName: string | null; user: { id: string } }

async function boardEntryFor(viewer: string, scope: 'workspace' | 'me') {
  session.current = { user: { id: viewer } }
  const res = await historyGET(new NextRequest(`http://localhost/api/attendance/history?scope=${scope}&month=2026-11`))
  expect(res.status).toBe(200)
  const body = (await res.json()) as { records: BoardRow[] }
  const row = body.records.find((r) => r.recordKind === 'REQUEST' && r.requestType === 'SICK' && r.user.id === EMP)
  expect(row).toBeDefined()
  return row!
}

async function dayoffFor(viewer: string) {
  session.current = { user: { id: viewer } }
  const res = await dayoffsGET(new NextRequest(`http://localhost/api/attendance/dayoffs?userId=${EMP}&month=2026-11`))
  expect(res.status).toBe(200)
  const body = (await res.json()) as { dayoffs: { supportingDocumentUrl: string | null; supportingDocumentName: string | null }[] }
  expect(body.dayoffs).toHaveLength(1)
  return body.dayoffs[0]
}

beforeEach(() => {
  session.current = null
})

describe('attendance history board: request document link', () => {
  it('a BoD outside the approval tree gets the entry without the document link', async () => {
    const row = await boardEntryFor(BOD_OTHER_TREE, 'workspace')
    expect(row.supportingDocumentUrl).toBeNull()
    expect(row.supportingDocumentName).toBeNull()
  })

  it('the approver and the BoD of the tree still get the link', async () => {
    for (const who of [MGR, BOD]) {
      const row = await boardEntryFor(who, 'workspace')
      expect(row.supportingDocumentUrl).toBe(DOC_URL)
      expect(row.supportingDocumentName).toBe('surat-dokter.pdf')
    }
  })

  it('the owner still gets the link on their own history', async () => {
    const row = await boardEntryFor(EMP, 'me')
    expect(row.supportingDocumentUrl).toBe(DOC_URL)
  })
})

describe('day-off list: request document link', () => {
  it('a BoD outside the approval tree gets the day-off without the document link', async () => {
    const d = await dayoffFor(BOD_OTHER_TREE)
    expect(d.supportingDocumentUrl).toBeNull()
    expect(d.supportingDocumentName).toBeNull()
  })

  it('the BoD of the tree still gets the link', async () => {
    const d = await dayoffFor(BOD)
    expect(d.supportingDocumentUrl).toBe(DOC_URL)
  })
})
