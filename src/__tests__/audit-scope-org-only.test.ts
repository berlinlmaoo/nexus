import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { ORG_WORKSPACE_ID } from '@/lib/org'

/**
 * Audit read and restore scope come from the caller's role in the COMPANY workspace only. A role in any
 * other workspace (every sign-up is One Above All of their own) must not reach the audit rows of the
 * company people they have added to it.
 */

const { state } = vi.hoisted(() => ({
  state: {
    sessionUserId: null as string | null,
    memberships: [] as Array<{ userId: string; workspaceId: string; role: string }>,
    rows: [] as Array<{ id: string; userId: string; action: string; entityType: string; entityId: string; entityName: string | null; createdAt: Date; metadata: unknown }>,
  },
}))

vi.mock('@/lib/auth', () => ({ auth: vi.fn(async () => (state.sessionUserId ? { user: { id: state.sessionUserId } } : null)) }))

// A tiny evaluator for the `where` shapes the audit routes build, so the mock answers like Postgres would.
type Row = (typeof state.rows)[number]
function matches(row: Row, where: Record<string, unknown> | undefined): boolean {
  if (!where) return true
  for (const [key, cond] of Object.entries(where)) {
    if (key === 'AND') {
      if (!(cond as Record<string, unknown>[]).every((w) => matches(row, w))) return false
    } else if (key === 'OR') {
      // Search filters are not used by these tests.
      continue
    } else if (key === 'id' || key === 'userId' || key === 'action' || key === 'entityType') {
      if (row[key] !== cond) return false
    } else if (key === 'user') {
      const some = (cond as { workspaceMembers?: { some?: { workspaceId?: unknown } } }).workspaceMembers?.some
      const ws = some?.workspaceId
      const allowed = typeof ws === 'string' ? [ws] : ((ws as { in?: string[] } | undefined)?.in ?? [])
      const actorWs = state.memberships.filter((m) => m.userId === row.userId).map((m) => m.workspaceId)
      if (!actorWs.some((w) => allowed.includes(w))) return false
    } else {
      throw new Error(`audit-scope test: unsupported where key ${key}`)
    }
  }
  return true
}
const withUser = (row: Row) => ({ ...row, ipAddress: null, userAgent: null, user: { id: row.userId, name: row.userId, email: null, avatar: null } })

vi.mock('@/lib/prisma', () => ({
  default: {
    workspaceMember: {
      findMany: vi.fn(async ({ where }: { where: { userId: string } }) =>
        state.memberships.filter((m) => m.userId === where.userId).map(({ workspaceId, role }) => ({ workspaceId, role }))),
    },
    auditLog: {
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => state.rows.filter((r) => matches(r, where)).map(withUser)),
      count: vi.fn(async ({ where }: { where: Record<string, unknown> }) => state.rows.filter((r) => matches(r, where)).length),
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        const row = state.rows.find((r) => matches(r, where))
        return row ? withUser(row) : null
      }),
    },
    user: { findMany: vi.fn(async () => []), findUnique: vi.fn(async () => null) },
    task: { findMany: vi.fn(async () => []), findUnique: vi.fn(async () => null) },
    project: { findMany: vi.fn(async () => []), findUnique: vi.fn(async () => null) },
    customField: { findMany: vi.fn(async () => []) },
    officeLocation: { findMany: vi.fn(async () => []) },
    form: { findMany: vi.fn(async () => []) },
    taskList: { findMany: vi.fn(async () => []) },
    workspace: { findMany: vi.fn(async () => []) },
    team: { findMany: vi.fn(async () => []) },
  },
}))

const { restoreDeletion } = vi.hoisted(() => ({ restoreDeletion: vi.fn() }))
vi.mock('@/lib/deletion-snapshot', () => ({
  restoreDeletion,
  restoreInfoFor: vi.fn(async () => new Map()),
  restoreDetailFor: vi.fn(async () => null),
}))
vi.mock('@/lib/deletion-entities', () => ({ entityLabelOf: vi.fn(() => 'doc') }))
vi.mock('@/lib/deletion-restore-followup', () => ({ afterRestore: vi.fn(async () => ({ projectId: null })) }))
vi.mock('@/lib/chat-membership', () => ({ syncProjectRoomSafe: vi.fn(async () => {}) }))
vi.mock('@/lib/socket-emitter', () => ({ emitAuditChanged: vi.fn(), emitWorkspaceChanged: vi.fn() }))
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(async () => {}) }))

import { GET as listAudit } from '@/app/api/audit/route'
import { GET as getAuditEntry } from '@/app/api/audit/[id]/route'
import { POST as restoreAuditEntry } from '@/app/api/audit/[id]/restore/route'

const PERSONAL = 'ws-personal-of-signup'
const OTHER = 'ws-someone-else'
const CEO_ROW = 'audit-ceo-delete'
const OUTSIDER_ROW = 'audit-outsider-delete'

function as(userId: string) {
  state.sessionUserId = userId
}
const listReq = () => new NextRequest('http://localhost/api/audit')
const entryReq = (id: string) => new NextRequest(`http://localhost/api/audit/${id}`)
const restoreReq = (id: string) => new NextRequest(`http://localhost/api/audit/${id}/restore`, { method: 'POST' })
const params = (id: string) => ({ params: Promise.resolve({ id }) })

beforeEach(() => {
  vi.clearAllMocks()
  restoreDeletion.mockResolvedValue({
    ok: true,
    entityType: 'doc',
    entityId: 'doc-1',
    entityName: 'Doc',
    meta: null,
    fromBackup: false,
    result: { inserted: { Doc: 1 }, foldersCreated: 0, skipped: 0, relinked: 0 },
  })
  state.memberships = [
    // A company member who was added to someone's personal workspace.
    { userId: 'ceo', workspaceId: ORG_WORKSPACE_ID, role: 'BOD' },
    { userId: 'ceo', workspaceId: PERSONAL, role: 'STAFF' },
    // Admins of the personal workspace only.
    { userId: 'signup-oaa', workspaceId: PERSONAL, role: 'ONE_ABOVE_ALL' },
    { userId: 'signup-bod', workspaceId: PERSONAL, role: 'BOD' },
    { userId: 'signup-manager', workspaceId: PERSONAL, role: 'MANAGER' },
    // Company admins.
    { userId: 'org-oaa', workspaceId: ORG_WORKSPACE_ID, role: 'ONE_ABOVE_ALL' },
    { userId: 'org-bod', workspaceId: ORG_WORKSPACE_ID, role: 'BOD' },
    { userId: 'org-manager', workspaceId: ORG_WORKSPACE_ID, role: 'MANAGER' },
    { userId: 'org-staff', workspaceId: ORG_WORKSPACE_ID, role: 'STAFF' },
    // Someone with no company membership at all.
    { userId: 'outsider', workspaceId: OTHER, role: 'ONE_ABOVE_ALL' },
  ]
  const base = { action: 'delete', entityType: 'doc', entityId: 'doc-1', entityName: 'Doc', createdAt: new Date('2026-12-01T00:00:00Z'), metadata: null }
  state.rows = [
    { ...base, id: CEO_ROW, userId: 'ceo' },
    { ...base, id: OUTSIDER_ROW, userId: 'outsider' },
  ]
})

describe('audit scope: a role outside the company workspace grants nothing', () => {
  for (const user of ['signup-oaa', 'signup-bod', 'signup-manager']) {
    it(`${user} (admin of a personal workspace that holds a company member) cannot list the audit log`, async () => {
      as(user)
      const res = await listAudit(listReq())
      expect(res.status).toBe(403)
    })

    it(`${user} cannot open the company member's audit entry`, async () => {
      as(user)
      const res = await getAuditEntry(entryReq(CEO_ROW), params(CEO_ROW))
      expect(res.status).toBe(403)
    })

    it(`${user} cannot restore the company member's deletion`, async () => {
      as(user)
      const res = await restoreAuditEntry(restoreReq(CEO_ROW), params(CEO_ROW))
      expect(res.status).toBe(403)
      expect(restoreDeletion).not.toHaveBeenCalled()
    })
  }

  it('company STAFF cannot read the audit log', async () => {
    as('org-staff')
    expect((await listAudit(listReq())).status).toBe(403)
  })
})

describe('audit scope: company admins keep their access', () => {
  it('company One Above All sees every row and may restore any of them', async () => {
    as('org-oaa')
    const res = await listAudit(listReq())
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.logs.map((l: { id: string }) => l.id).sort()).toEqual([CEO_ROW, OUTSIDER_ROW].sort())
    expect(body.canRestore).toBe(true)

    const restored = await restoreAuditEntry(restoreReq(OUTSIDER_ROW), params(OUTSIDER_ROW))
    expect(restored.status).toBe(200)
    expect(restoreDeletion).toHaveBeenCalledWith(OUTSIDER_ROW, 'org-oaa')
  })

  it('company BoD sees and restores rows of company members only', async () => {
    as('org-bod')
    const res = await listAudit(listReq())
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.logs.map((l: { id: string }) => l.id)).toEqual([CEO_ROW])
    expect(body.canRestore).toBe(true)

    const entry = await getAuditEntry(entryReq(CEO_ROW), params(CEO_ROW))
    expect(entry.status).toBe(200)
    expect((await entry.json()).canRestore).toBe(true)

    const restored = await restoreAuditEntry(restoreReq(CEO_ROW), params(CEO_ROW))
    expect(restored.status).toBe(200)
    expect(restoreDeletion).toHaveBeenCalledWith(CEO_ROW, 'org-bod')
  })

  it('company BoD cannot open or restore a row by an actor outside the company', async () => {
    as('org-bod')
    expect((await getAuditEntry(entryReq(OUTSIDER_ROW), params(OUTSIDER_ROW))).status).toBe(404)
    expect((await restoreAuditEntry(restoreReq(OUTSIDER_ROW), params(OUTSIDER_ROW))).status).toBe(404)
    expect(restoreDeletion).not.toHaveBeenCalled()
  })

  it('company Manager reads company rows but may not restore', async () => {
    as('org-manager')
    const res = await listAudit(listReq())
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.logs.map((l: { id: string }) => l.id)).toEqual([CEO_ROW])
    expect(body.canRestore).toBe(false)

    const entry = await getAuditEntry(entryReq(CEO_ROW), params(CEO_ROW))
    expect(entry.status).toBe(200)
    expect((await entry.json()).canRestore).toBe(false)

    const restored = await restoreAuditEntry(restoreReq(CEO_ROW), params(CEO_ROW))
    expect(restored.status).toBe(403)
    expect((await restored.json()).code).toBe('RESTORE_FORBIDDEN')
    expect(restoreDeletion).not.toHaveBeenCalled()
  })
})
