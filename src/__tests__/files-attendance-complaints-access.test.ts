import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

// /api/files for attendance and complaint uploads: a file is served only to someone who may read the
// record, request or complaint that carries it. A signed-in account with no relation to it, a path no
// row carries, and anything else under those folders get a 404 and no bytes.

const session = { current: null as null | { user: { id: string } } }
vi.mock('@/lib/auth', () => ({ auth: vi.fn(async () => session.current) }))
vi.mock('@/lib/legacy-ids', () => ({ legacyFileRedirect: vi.fn(async () => null) }))
vi.mock('@/lib/former-recaps', () => ({ formerMembersOf: vi.fn(async () => []), isExemptRole: (r: string) => r === 'BOD' || r === 'ONE_ABOVE_ALL' }))
vi.mock('@/lib/avatar-thumb', () => ({ avatarThumbnail: vi.fn(async () => null), avatarThumbWidth: () => null }))
vi.mock('@/lib/chat-access', () => ({ chatFileCarrierFor: vi.fn(async () => null), uploadedChatFile: vi.fn(async () => false) }))

const EMP = '0190a000-0000-7000-8000-000000000001' // the employee / reporter
const MGR = '0190a000-0000-7000-8000-000000000002' // the employee's approver (Bagan Approval)
const BOD = '0190a000-0000-7000-8000-000000000003' // BoD of the same workspace
const STRANGER = '0190a000-0000-7000-8000-000000000004' // same workspace, no relation
const OUTSIDER = '0190a000-0000-7000-8000-000000000005' // BoD of ANOTHER workspace
const VIEWALL = '0190a000-0000-7000-8000-000000000006' // Staff Management (read-only, whole workspace)
const BOD_OTHER_TREE = '0190a000-0000-7000-8000-000000000007' // BoD of the same workspace, EMP not in their tree
const OAA = '0190a000-0000-7000-8000-000000000008' // One Above All of the same workspace

const SELFIE = `checkin-${EMP}-6f1c1a52-8a0b-4b7e-9d43-2f0c8c1d7e11.jpg`
const SICK_NOTE = `request-${EMP}-1b2f5c3e-4d6a-4e8f-9a0b-c1d2e3f4a5b6.pdf`
const EVIDENCE = 'ev-9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d.jpg'
const ORPHAN = `checkin-${EMP}-00000000-0000-4000-8000-000000000000.jpg` // on disk, carried by no row
const ORPHAN_EVIDENCE = 'ev-00000000-0000-4000-8000-000000000000.jpg'

type Member = { userId: string; workspaceId: string; role: string; approverId: string | null; attendanceViewAll?: boolean; joinedAt: Date; workspace: { id: string; name: string; slug: string } }
const ws = (id: string) => ({ id, name: id, slug: id })
const MEMBERS: Member[] = [
  { userId: EMP, workspaceId: 'ws-1', role: 'STAFF', approverId: MGR, joinedAt: new Date(1), workspace: ws('ws-1') },
  { userId: MGR, workspaceId: 'ws-1', role: 'MANAGER', approverId: BOD, joinedAt: new Date(1), workspace: ws('ws-1') },
  { userId: BOD, workspaceId: 'ws-1', role: 'BOD', approverId: null, joinedAt: new Date(1), workspace: ws('ws-1') },
  { userId: STRANGER, workspaceId: 'ws-1', role: 'STAFF', approverId: BOD, joinedAt: new Date(1), workspace: ws('ws-1') },
  { userId: VIEWALL, workspaceId: 'ws-1', role: 'STAFF', approverId: BOD, attendanceViewAll: true, joinedAt: new Date(1), workspace: ws('ws-1') },
  { userId: BOD_OTHER_TREE, workspaceId: 'ws-1', role: 'BOD', approverId: null, joinedAt: new Date(1), workspace: ws('ws-1') },
  { userId: OAA, workspaceId: 'ws-1', role: 'ONE_ABOVE_ALL', approverId: null, joinedAt: new Date(1), workspace: ws('ws-1') },
  { userId: OUTSIDER, workspaceId: 'ws-2', role: 'BOD', approverId: null, joinedAt: new Date(1), workspace: ws('ws-2') },
]
const RECORDS = [{ userId: EMP, workspaceId: 'ws-1', checkInPhotoUrl: `/api/files/attendance/${SELFIE}`, checkOutPhotoUrl: null, correctionEvidenceUrl: null }]
const REQUESTS = [{ userId: EMP, workspaceId: 'ws-1', supportingDocumentUrl: `/api/files/attendance/requests/${SICK_NOTE}` }]
const COMPLAINTS = [{ reporterId: EMP, workspaceId: 'ws-1', evidenceUrl: `/api/files/complaints/${EVIDENCE}`, attachments: [{ url: `/api/files/complaints/${EVIDENCE}` }] }]

type Where = Record<string, unknown>
const fieldsMatch = (row: Record<string, unknown>, where: Where): boolean =>
  Object.entries(where).every(([k, v]) => {
    if (k === 'OR') return (v as Where[]).some((w): boolean => fieldsMatch(row, w))
    if (k === 'attachments') {
      const url = (v as { some: { url: string } }).some.url
      return (row.attachments as { url: string }[]).some((a) => a.url === url)
    }
    if (v && typeof v === 'object' && 'not' in (v as Where)) return row[k] !== (v as Where).not
    return row[k] === v
  })
const pick = <T extends Record<string, unknown>>(row: T | undefined, select?: Record<string, boolean>) =>
  row && select ? Object.fromEntries(Object.keys(select).map((k) => [k, row[k]])) : (row ?? null)

vi.mock('@/lib/prisma', () => {
  const prismaMock = {
    $transaction: vi.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
    user: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => ({ id: where.id, name: where.id, email: null, avatar: null })) },
    workspaceMember: {
      findFirst: vi.fn(async ({ where }: { where: Where }) => MEMBERS.find((m) => fieldsMatch(m, where)) ?? null),
      findUnique: vi.fn(async ({ where, select }: { where: { userId_workspaceId: { userId: string; workspaceId: string } }; select?: Record<string, boolean> }) =>
        pick(MEMBERS.find((m) => m.userId === where.userId_workspaceId.userId && m.workspaceId === where.userId_workspaceId.workspaceId), select)),
      findMany: vi.fn(async ({ where, select }: { where: Where; select?: Record<string, boolean> }) =>
        MEMBERS.filter((m) => fieldsMatch(m, where)).map((m) => pick(m, select))),
    },
    attendanceRecord: {
      findFirst: vi.fn(async ({ where, select }: { where: Where; select?: Record<string, boolean> }) => pick(RECORDS.find((r) => fieldsMatch(r, where)), select)),
    },
    attendanceRequest: {
      findFirst: vi.fn(async ({ where, select }: { where: Where; select?: Record<string, boolean> }) => pick(REQUESTS.find((r) => fieldsMatch(r, where)), select)),
    },
    complaint: {
      findFirst: vi.fn(async ({ where, select }: { where: Where; select?: Record<string, boolean> }) => pick(COMPLAINTS.find((c) => fieldsMatch(c, where)), select)),
    },
  }
  return { default: prismaMock }
})

import { GET } from '@/app/api/files/[...path]/route'

let root: string
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'nexus-files-'))
  const up = join(root, 'public', 'uploads')
  mkdirSync(join(up, 'attendance', 'requests'), { recursive: true })
  mkdirSync(join(up, 'complaints'), { recursive: true })
  writeFileSync(join(up, 'attendance', SELFIE), 'SELFIE-BYTES')
  writeFileSync(join(up, 'attendance', ORPHAN), 'ORPHAN-BYTES')
  writeFileSync(join(up, 'attendance', 'requests', SICK_NOTE), 'SICK-NOTE-BYTES')
  writeFileSync(join(up, 'complaints', EVIDENCE), 'EVIDENCE-BYTES')
  writeFileSync(join(up, 'complaints', ORPHAN_EVIDENCE), 'ORPHAN-EVIDENCE-BYTES')
  vi.spyOn(process, 'cwd').mockReturnValue(root)
})
afterAll(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})
beforeEach(() => {
  session.current = null
})

async function fetchAs(userId: string | null, rel: string) {
  session.current = userId ? { user: { id: userId } } : null
  const req = new NextRequest(`http://localhost/api/files/${rel}`)
  const res = await GET(req, { params: Promise.resolve({ path: rel.split('/') }) })
  const body = res.body ? Buffer.from(await res.arrayBuffer()).toString() : ''
  return { status: res.status, body, cacheControl: res.headers.get('cache-control') }
}

describe('/api/files attendance uploads', () => {
  it('refuses a signed-in user with no relation to the record (no bytes)', async () => {
    for (const who of [STRANGER, OUTSIDER]) {
      const r = await fetchAs(who, `attendance/${SELFIE}`)
      expect(r.status).toBe(404)
      expect(r.body).not.toContain('SELFIE-BYTES')
      const d = await fetchAs(who, `attendance/requests/${SICK_NOTE}`)
      expect(d.status).toBe(404)
      expect(d.body).not.toContain('SICK-NOTE-BYTES')
    }
  })

  it('refuses a request without a session', async () => {
    const r = await fetchAs(null, `attendance/${SELFIE}`)
    expect(r.status).toBe(401)
    expect(r.body).not.toContain('SELFIE-BYTES')
  })

  it('serves the selfie and supporting document to the employee themself, uncached', async () => {
    const r = await fetchAs(EMP, `attendance/${SELFIE}`)
    expect(r.status).toBe(200)
    expect(r.body).toBe('SELFIE-BYTES')
    expect(r.cacheControl).toBe('private, no-store')
    const d = await fetchAs(EMP, `attendance/requests/${SICK_NOTE}`)
    expect(d.status).toBe(200)
    expect(d.body).toBe('SICK-NOTE-BYTES')
  })

  it('serves them to the approver, the BoD and Staff Management of that workspace', async () => {
    for (const who of [MGR, BOD, VIEWALL]) {
      const r = await fetchAs(who, `attendance/${SELFIE}`)
      expect(r.status).toBe(200)
      expect(r.body).toBe('SELFIE-BYTES')
      const d = await fetchAs(who, `attendance/requests/${SICK_NOTE}`)
      expect(d.status).toBe(200)
      expect(d.body).toBe('SICK-NOTE-BYTES')
    }
  })

  it('follows the request read rule for a request document: a BoD outside the approval tree is denied', async () => {
    // The request list scopes a BoD to their own tree of the Bagan Approval (approvalScopeUserIds).
    const d = await fetchAs(BOD_OTHER_TREE, `attendance/requests/${SICK_NOTE}`)
    expect(d.status).toBe(404)
    expect(d.body).not.toContain('SICK-NOTE-BYTES')
    // Approvers in the tree, and One Above All, still get it.
    for (const who of [MGR, BOD, OAA]) {
      const ok = await fetchAs(who, `attendance/requests/${SICK_NOTE}`)
      expect(ok.status).toBe(200)
      expect(ok.body).toBe('SICK-NOTE-BYTES')
    }
    // A record's selfie keeps the record's rule (the whole workspace for a BoD).
    const r = await fetchAs(BOD_OTHER_TREE, `attendance/${SELFIE}`)
    expect(r.status).toBe(200)
    expect(r.body).toBe('SELFIE-BYTES')
  })

  it('denies a file on disk that no record or request carries, even to its would-be owner', async () => {
    const r = await fetchAs(EMP, `attendance/${ORPHAN}`)
    expect(r.status).toBe(404)
    expect(r.body).not.toContain('ORPHAN-BYTES')
    expect((await fetchAs(BOD, `attendance/${ORPHAN}`)).status).toBe(404)
  })

  it('denies the folder itself and paths that only look like a carried file', async () => {
    expect((await fetchAs(BOD, 'attendance')).status).toBe(404)
    expect((await fetchAs(BOD, 'attendance/requests')).status).toBe(404)
    // The selfie's URL is attendance/<name>; the same name under requests/ is not that row's file.
    expect((await fetchAs(EMP, `attendance/requests/${SELFIE}`)).status).toBe(404)
  })
})

describe('/api/files complaint evidence', () => {
  it('refuses a signed-in user with no relation to the complaint (no bytes)', async () => {
    for (const who of [STRANGER, MGR, OUTSIDER]) {
      const r = await fetchAs(who, `complaints/${EVIDENCE}`)
      expect(r.status).toBe(404)
      expect(r.body).not.toContain('EVIDENCE-BYTES')
    }
  })

  it('serves the evidence to the reporter and to a BoD of the workspace', async () => {
    for (const who of [EMP, BOD]) {
      const r = await fetchAs(who, `complaints/${EVIDENCE}`)
      expect(r.status).toBe(200)
      expect(r.body).toBe('EVIDENCE-BYTES')
      expect(r.cacheControl).toBe('private, no-store')
    }
  })

  it('denies evidence that no complaint carries', async () => {
    const r = await fetchAs(BOD, `complaints/${ORPHAN_EVIDENCE}`)
    expect(r.status).toBe(404)
    expect(r.body).not.toContain('ORPHAN-EVIDENCE-BYTES')
  })
})
