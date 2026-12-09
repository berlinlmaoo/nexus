// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

// Workspace invitations need the invitee's consent (security fix, owner 9 Dec 2026).
//
// POST /api/workspaces/members used to make an EXISTING account a WorkspaceMember on the spot. Every self-signup is
// One Above All of their own personal workspace, so anyone could pull anyone in: then GET members showed the victim's
// phone number, a shared-workspace DM opened, and absorbPersonalWorkspace deleted the victim's personal workspace.
// These pin the fix against an in-memory database: an existing account gets a PENDING invitation and nothing else;
// only the invitee can accept or decline it; accept makes the membership with the invited role; a brand-new address
// still joins directly as before.

type User = { id: string; name: string; email: string; avatar: string | null; phoneNumber: string | null; googleWorkspaceEmail: string | null }
type Member = {
  id: string; userId: string; workspaceId: string; role: string; attendanceRole: string; joinedAt: Date
  attendanceViewAll: boolean; attendanceShiftStartTime: null; attendanceShiftEndTime: null; attendanceShiftByDay: null
  flexiTimeEnabled: boolean; noGeofenceMode: boolean; restDays: number[]; approverId: null
}
type Workspace = { id: string; name: string; projects: number; teams: number; attendanceRecords: number; vaultItems: number }
type Invitation = {
  id: string; workspaceId: string; inviteeId: string; inviterId: string; role: string; attendanceRole: string
  status: string; version: number; absorbPersonalWorkspace: boolean; createdAt: Date; updatedAt: Date; expiresAt: Date; respondedAt: Date | null
}

const db = vi.hoisted(() => ({
  actor: "",
  seq: 0,
  users: [] as User[],
  members: [] as Member[],
  workspaces: [] as Workspace[],
  invitations: [] as Invitation[],
  notified: [] as Array<{ userId: string; invitationId: string }>,
  teams: [] as Array<{ id: string; name: string; workspaceId: string }>,
  teamMembers: [] as Array<{ teamId: string; userId: string }>,
  emails: [] as Array<{ to: string; subject: string }>,
  projects: [] as Array<{ id: string; workspaceId: string }>,
  teamProjects: [] as Array<{ teamId: string; projectId: string }>,
  /** Rows in other tables with a foreign key to Workspace (Goal, DocTemplate, ...), by table name. */
  content: [] as Array<{ table: string; workspaceId: string }>,
  testNo: 0,
}))

// The real limiter, with its window scoped to the test so one test's invitations don't count against the next.
vi.mock("@/lib/rate-limit", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/rate-limit")>()
  return { ...real, checkRateLimitByKey: (scope: string, key: string, o?: { limit?: number; windowSeconds?: number }) => real.checkRateLimitByKey(`${scope}#${db.testNo}`, key, o) }
})

vi.mock("@/lib/auth", () => ({ auth: async () => (db.actor ? { user: { id: db.actor } } : null) }))
vi.mock("@/lib/audit", () => ({ logAudit: () => {} }))
vi.mock("@/lib/chat-membership", () => ({ syncUserRoomsSafe: async () => {}, syncProjectRoomSafe: async () => {} }))
vi.mock("@/lib/pipeline-access", () => ({ pipelineFlags: async () => ({ canAccessPipeline: false, pipelineProjectId: null }) }))
vi.mock("@/lib/legal/access", () => ({ hasLegalAccess: async () => false }))
vi.mock("@/lib/personal-visibility", () => ({ personalScope: async () => ({ all: true, canSee: () => true }) }))
vi.mock("@/lib/org", () => ({
  ORG_WORKSPACE_ID: "ws-org",
  orgRoleOf: async () => null,
  canWriteGlobalAccount: async () => false,
  // Control Room's rule: BoD+ in the target workspace (the real one also bounds the role; not under test here).
  membershipChangeError: async (callerId: string, workspaceId: string) =>
    db.members.some((m) => m.userId === callerId && m.workspaceId === workspaceId && (m.role === "BOD" || m.role === "ONE_ABOVE_ALL")) ? null : "denied",
}))
vi.mock("@/lib/admin-access", () => ({
  getAdminSessionContext: async () => (db.actor ? { session: { user: { id: db.actor } }, context: { user: { id: db.actor }, canAccessUserManagement: true } } : { session: null, context: null }),
}))
vi.mock("@/lib/team-sync", () => ({ syncTeamMemberAccess: async () => {}, syncTeamProjectAccess: async () => {}, revokeTeamProjectAccess: async () => {}, revokeTeamMemberAccess: async () => {} }))
vi.mock("@/lib/workspace-defaults", () => ({ getPrimaryWorkspaceDefaults: () => ({ slug: "primary-ws", name: "Primary Workspace" }) }))
vi.mock("bcryptjs", () => ({ default: { hash: async () => "hashed" } }))
vi.mock("@/lib/notification-service", () => ({
  notifyWorkspaceInvitation: async (d: { userId: string; invitationId: string }) => { db.notified.push({ userId: d.userId, invitationId: d.invitationId }) },
}))
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  sendEmail: async (p: { to: string; subject: string }) => { db.emails.push({ to: p.to, subject: p.subject }); return true },
}))

vi.mock("@/lib/prisma", () => {
  const id = (p: string) => `${p}-${++db.seq}`
  const user = (uid: string) => db.users.find((u) => u.id === uid)!
  const ws = (wid: string) => db.workspaces.find((w) => w.id === wid)!
  const byJoined = (a: Member, b: Member) => a.joinedAt.getTime() - b.joinedAt.getTime()
  type W = Record<string, unknown>
  const memberMatch = (m: Member, where: W) => {
    const uid = where.userId as string | { in: string[] } | undefined
    if (typeof uid === "string" && m.userId !== uid) return false
    if (uid && typeof uid === "object" && !uid.in.includes(m.userId)) return false
    if (typeof where.workspaceId === "string" && m.workspaceId !== where.workspaceId) return false
    const not = (where.workspaceId as { not?: string } | undefined)?.not
    if (not && m.workspaceId === not) return false
    return true
  }
  const memberRow = (m: Member) => ({
    ...m,
    workspace: ws(m.workspaceId),
    user: user(m.userId),
    approver: null,
  })
  const invMatch = (i: Invitation, where: W) => {
    for (const k of ["id", "inviteeId", "workspaceId", "status"] as const) if (where[k] !== undefined && i[k] !== where[k]) return false
    const gt = (where.expiresAt as { gt?: Date } | undefined)?.gt
    if (gt && !(i.expiresAt > gt)) return false
    return true
  }
  const invRow = (i: Invitation) => ({
    ...i,
    workspace: { id: i.workspaceId, name: ws(i.workspaceId).name },
    invitee: user(i.inviteeId),
    inviter: user(i.inviterId),
  })
  const prisma = {
    user: {
      findFirst: async ({ where }: { where: { email: { equals: string } } }) =>
        db.users.find((u) => u.email.toLowerCase() === where.email.equals.toLowerCase()) ?? null,
      findUnique: async ({ where }: { where: { id: string } }) => db.users.find((u) => u.id === where.id) ?? null,
      findMany: async ({ where }: { where?: { id?: { in: string[] } } } = {}) =>
        where?.id ? db.users.filter((u) => where.id!.in.includes(u.id)) : [],
      create: async ({ data }: { data: { email: string; name: string } }) => {
        const u: User = { id: id("u"), name: data.name, email: data.email, avatar: null, phoneNumber: null, googleWorkspaceEmail: null }
        db.users.push(u)
        return u
      },
    },
    workspace: {
      delete: async ({ where }: { where: { id: string } }) => {
        db.workspaces = db.workspaces.filter((w) => w.id !== where.id)
        db.members = db.members.filter((m) => m.workspaceId !== where.id)
        return { id: where.id }
      },
    },
    workspaceMember: {
      findFirst: async ({ where }: { where: W }) => {
        const m = db.members.filter((x) => memberMatch(x, where)).sort(byJoined)[0]
        return m ? memberRow(m) : null
      },
      findUnique: async ({ where }: { where: { userId_workspaceId?: { userId: string; workspaceId: string }; id?: string } }) => {
        const k = where.userId_workspaceId
        const m = k ? db.members.find((x) => x.userId === k.userId && x.workspaceId === k.workspaceId) : db.members.find((x) => x.id === where.id)
        return m ? memberRow(m) : null
      },
      findMany: async ({ where }: { where: W }) => {
        const rows = db.members.filter((x) => memberMatch(x, where)).sort(byJoined).map((m) => {
          const w = ws(m.workspaceId)
          return {
            ...memberRow(m),
            workspace: { ...w, _count: { members: db.members.filter((y) => y.workspaceId === w.id).length, projects: w.projects, teams: w.teams, attendanceRecords: w.attendanceRecords, vaultItems: w.vaultItems } },
          }
        })
        return rows
      },
      create: async ({ data }: { data: { userId: string; workspaceId: string; role: string; attendanceRole?: string } }) => {
        if (db.members.some((x) => x.userId === data.userId && x.workspaceId === data.workspaceId)) throw new Error("P2002")
        const m: Member = {
          id: id("m"), userId: data.userId, workspaceId: data.workspaceId, role: data.role, attendanceRole: data.attendanceRole ?? "NONE",
          joinedAt: new Date(Date.now() + db.seq), attendanceViewAll: false, attendanceShiftStartTime: null, attendanceShiftEndTime: null,
          attendanceShiftByDay: null, flexiTimeEnabled: false, noGeofenceMode: false, restDays: [], approverId: null,
        }
        db.members.push(m)
        return memberRow(m)
      },
      delete: async ({ where }: { where: { id: string } }) => {
        db.members = db.members.filter((m) => m.id !== where.id)
        return { id: where.id }
      },
      createMany: async ({ data }: { data: Array<{ userId: string; workspaceId: string; role: string }> }) => {
        let count = 0
        for (const d of data) {
          if (db.members.some((x) => x.userId === d.userId && x.workspaceId === d.workspaceId)) continue
          db.members.push({
            id: id("m"), userId: d.userId, workspaceId: d.workspaceId, role: d.role, attendanceRole: "NONE", joinedAt: new Date(Date.now() + db.seq),
            attendanceViewAll: false, attendanceShiftStartTime: null, attendanceShiftEndTime: null, attendanceShiftByDay: null,
            flexiTimeEnabled: false, noGeofenceMode: false, restDays: [], approverId: null,
          })
          count++
        }
        return { count }
      },
    },
    team: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        const t = db.teams.find((x) => x.id === where.id)
        if (!t) return null
        const w = ws(t.workspaceId)
        return { ...t, attendanceShiftOverrideEnabled: false, attendanceShiftStartTime: null, attendanceShiftEndTime: null, workspace: { slug: w.id, name: w.name } }
      },
    },
    teamMember: {
      findMany: async ({ where }: { where: { teamId: string } }) => db.teamMembers.filter((x) => x.teamId === where.teamId).map((x) => ({ userId: x.userId })),
      createMany: async ({ data }: { data: Array<{ teamId: string; userId: string }> }) => {
        for (const d of data) if (!db.teamMembers.some((x) => x.teamId === d.teamId && x.userId === d.userId)) db.teamMembers.push({ teamId: d.teamId, userId: d.userId })
        return { count: data.length }
      },
    },
    workspaceInvitation: {
      upsert: async ({ where, create, update }: { where: { workspaceId_inviteeId: { workspaceId: string; inviteeId: string } }; create: Partial<Invitation>; update: Partial<Invitation> }) => {
        const k = where.workspaceId_inviteeId
        const hit = db.invitations.find((i) => i.workspaceId === k.workspaceId && i.inviteeId === k.inviteeId)
        if (hit) {
          const { version, ...rest } = update as Partial<Invitation> & { version?: { increment: number } }
          Object.assign(hit, rest, { updatedAt: new Date(), version: hit.version + (version?.increment ?? 0) })
          return hit
        }
        const row = { id: id("inv"), createdAt: new Date(), updatedAt: new Date(), respondedAt: null, version: 1, ...create } as Invitation
        db.invitations.push(row)
        return row
      },
      findUnique: async ({ where }: { where: { id: string } }) => {
        const i = db.invitations.find((x) => x.id === where.id)
        return i ? invRow(i) : null
      },
      findMany: async ({ where }: { where: W }) => db.invitations.filter((i) => invMatch(i, where)).map(invRow),
      updateMany: async ({ where, data }: { where: W; data: Partial<Invitation> }) => {
        const hits = db.invitations.filter((i) => invMatch(i, where))
        hits.forEach((i) => Object.assign(i, data))
        return { count: hits.length }
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<Invitation> & { version?: { increment: number } } }) => {
        const i = db.invitations.find((x) => x.id === where.id)!
        const { version, ...rest } = data
        Object.assign(i, rest, { version: i.version + (version?.increment ?? 0) })
        return i
      },
    },
    project: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        const p = db.projects.find((x) => x.id === where.id)
        return p ? { ...p, name: p.id, color: null, icon: null, status: "ACTIVE" } : null
      },
    },
    teamProject: {
      upsert: async ({ create }: { create: { teamId: string; projectId: string } }) => {
        db.teamProjects.push(create)
        return { id: `tp-${create.teamId}-${create.projectId}`, ...create, project: { id: create.projectId } }
      },
    },
    // Raw SQL the invitation routes run inside transactions, interpreted against the fake tables.
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join("?")
      if (sql.includes('FROM "WorkspaceInvitation"') && sql.includes("FOR UPDATE")) {
        const [invId, invitee] = values as string[]
        const i = db.invitations.find((x) => x.id === invId && (invitee === undefined || x.inviteeId === invitee))
        return i ? [{ ...i }] : []
      }
      if (sql.includes('FROM "WorkspaceMember"') && sql.includes("FOR SHARE")) {
        const [uid, wid] = values as string[]
        const m = db.members.find((x) => x.userId === uid && x.workspaceId === wid)
        return m ? [{ role: m.role }] : []
      }
      if (sql.includes('FROM "Workspace"') && sql.includes("FOR UPDATE")) {
        const w = db.workspaces.find((x) => x.id === values[0])
        return w ? [{ id: w.id, name: w.name, slug: w.id }] : []
      }
      if (sql.includes('FROM "WorkspaceMember"') && sql.includes("ONE_ABOVE_ALL")) {
        const [wid, uid] = values as string[]
        return db.members.some((m) => m.workspaceId === wid && m.userId === uid && m.role === "ONE_ABOVE_ALL") ? [{ "?column?": 1 }] : []
      }
      throw new Error(`unexpected $queryRaw: ${sql}`)
    },
    // A plain DELETE, as Postgres runs it: whatever conditions decide it must have been checked before.
    $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join("?")
      if (!sql.includes('DELETE FROM "Workspace"')) throw new Error(`unexpected $executeRaw: ${sql}`)
      const wid = values[0] as string
      if (!db.workspaces.some((x) => x.id === wid)) return 0
      db.workspaces = db.workspaces.filter((x) => x.id !== wid)
      db.members = db.members.filter((m) => m.workspaceId !== wid)
      db.projects = db.projects.filter((p) => p.workspaceId !== wid)
      db.content = db.content.filter((c) => c.workspaceId !== wid)
      return 1
    },
    // The catalog read and the blockers query of lib/workspace-emptiness.ts, against the fake tables. The fake
    // schema has these foreign keys to Workspace; the real list comes from pg_constraint (verified on PGlite).
    $queryRawUnsafe: async (sql: string, ...values: unknown[]) => {
      if (sql.includes("pg_constraint")) {
        return ["WorkspaceMember", "Project", "Goal", "DocTemplate", "WorkspaceInvitation"].map((t) => ({ table: `"${t}"`, column: '"workspaceId"' }))
      }
      if (sql.includes("blockers")) {
        const [wid, uid] = values as string[]
        const w = db.workspaces.find((x) => x.id === wid)
        const out = new Set<string>()
        if (sql.includes('"WorkspaceMember" t') && db.members.some((m) => m.workspaceId === wid && !(m.userId === uid && m.role === "ONE_ABOVE_ALL"))) out.add("WorkspaceMember")
        if (sql.includes('"Project" t') && (db.projects.some((p) => p.workspaceId === wid) || (w?.projects ?? 0) > 0)) out.add("Project")
        if (sql.includes('"WorkspaceInvitation" t') && db.invitations.some((i) => i.workspaceId === wid)) out.add("WorkspaceInvitation")
        for (const c of db.content) if (c.workspaceId === wid && sql.includes(`"${c.table}" t`)) out.add(c.table)
        return [...out].map((table) => ({ table }))
      }
      throw new Error(`unexpected $queryRawUnsafe: ${sql}`)
    },
  }
  Object.assign(prisma.workspace, {
    findUnique: async ({ where }: { where: { id: string } }) => {
      const w = db.workspaces.find((x) => x.id === where.id)
      return w ? { id: w.id, name: w.name, slug: w.id } : null
    },
  })
  Object.assign(prisma, {
    $transaction: async (arg: unknown) =>
      Array.isArray(arg) ? Promise.all(arg) : (arg as (tx: unknown) => Promise<unknown>)(prisma),
  })
  return { default: prisma, prisma }
})

import { GET as getMembers, POST as postMember } from "@/app/api/workspaces/members/route"
import { GET as myInvitations } from "@/app/api/workspaces/invitations/route"
import { POST as accept } from "@/app/api/workspaces/invitations/[invitationId]/accept/route"
import { POST as decline } from "@/app/api/workspaces/invitations/[invitationId]/decline/route"
import { GET as workspaceInvitations } from "@/app/api/workspaces/members/invitations/route"
import { DELETE as cancel } from "@/app/api/workspaces/members/invitations/[invitationId]/route"
import { POST as teamsPost } from "@/app/api/teams/route"
import { WORKSPACE_REFERENCES_SQL, workspaceBlockersSql } from "@/lib/workspace-emptiness"
import { POST as controlRoomAdd } from "@/app/api/admin/users/[userId]/workspace-memberships/route"

const json = (method: string, url: string, body?: unknown) =>
  new NextRequest(`http://localhost${url}`, { method, ...(body !== undefined ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}) })
const as = (userId: string) => { db.actor = userId }
const params = (invitationId: string) => ({ params: Promise.resolve({ invitationId }) })

function addUser(uid: string, phone: string | null = null) {
  db.users.push({ id: uid, name: uid, email: `${uid}@example.test`, avatar: null, phoneNumber: phone, googleWorkspaceEmail: null })
}
function addMember(userId: string, workspaceId: string, role: string, joinedAt = new Date("2026-01-01T00:00:00Z")) {
  db.members.push({
    id: `m-${userId}-${workspaceId}`, userId, workspaceId, role, attendanceRole: "NONE", joinedAt, attendanceViewAll: false,
    attendanceShiftStartTime: null, attendanceShiftEndTime: null, attendanceShiftByDay: null, flexiTimeEnabled: false,
    noGeofenceMode: false, restDays: [], approverId: null,
  })
}
function addWorkspace(wid: string, name = wid) {
  db.workspaces.push({ id: wid, name, projects: 0, teams: 0, attendanceRecords: 0, vaultItems: 0 })
}

beforeEach(() => {
  db.actor = ""
  db.seq = 0
  db.users = []
  db.members = []
  db.workspaces = []
  db.invitations = []
  db.notified = []
  db.emails = []
  db.teams = []
  db.teamMembers = []
  db.projects = []
  db.teamProjects = []
  db.content = []
  db.testNo++
  // The attacker: a self-signup, One Above All of their own (fresh) workspace.
  addUser("attacker", "+6281111111111"); addWorkspace("ws-attacker", "Attacker's workspace"); addMember("attacker", "ws-attacker", "ONE_ABOVE_ALL")
  // The victim: another self-signup with an empty personal workspace and a personal phone number.
  addUser("victim", "+6282222222222"); addWorkspace("ws-victim", "Victim's workspace"); addMember("victim", "ws-victim", "ONE_ABOVE_ALL")
  // A bystander who must not be able to answer the victim's invitation.
  addUser("other"); addWorkspace("ws-other"); addMember("other", "ws-other", "ONE_ABOVE_ALL")
  // A BoD of the attacker's workspace (for cancel) and a Staff (who may not cancel).
  addUser("bod"); addMember("bod", "ws-attacker", "BOD", new Date("2026-01-02T00:00:00Z"))
  addUser("staff"); addMember("staff", "ws-attacker", "STAFF", new Date("2026-01-02T00:00:00Z"))
})

async function inviteVictim(body: Record<string, unknown> = {}) {
  as("attacker")
  const res = await postMember(json("POST", "/api/workspaces/members", { email: "Victim@Example.test", workspaceId: "ws-attacker", role: "MANAGER", absorbPersonalWorkspace: true, ...body }))
  return { res, body: await res.json() }
}

describe("POST /api/workspaces/members: an existing account is invited, not added", () => {
  it("creates no WorkspaceMember, only a pending invitation", async () => {
    const { res, body } = await inviteVictim()
    expect(res.status).toBe(201)
    expect(body.status).toBe("pending")
    expect(body.member).toBeNull()
    expect(db.members.some((m) => m.userId === "victim" && m.workspaceId === "ws-attacker")).toBe(false)
    expect(db.invitations).toHaveLength(1)
    expect(db.invitations[0]).toMatchObject({ workspaceId: "ws-attacker", inviteeId: "victim", inviterId: "attacker", role: "MANAGER", status: "PENDING" })
    expect(db.invitations[0].expiresAt.getTime()).toBeGreaterThan(Date.now() + 13 * 24 * 3600 * 1000)
  })

  it("the inviter's GET members does not list the invitee or their phone number", async () => {
    await inviteVictim()
    as("attacker")
    const res = await getMembers(json("GET", "/api/workspaces/members?workspaceId=ws-attacker"))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.members.map((m: { userId: string }) => m.userId)).not.toContain("victim")
    expect(JSON.stringify(body)).not.toContain("+6282222222222")
  })

  it("absorbs nothing: the invitee's personal workspace and membership stay", async () => {
    await inviteVictim({ absorbPersonalWorkspace: true })
    expect(db.workspaces.some((w) => w.id === "ws-victim")).toBe(true)
    expect(db.members.some((m) => m.userId === "victim" && m.workspaceId === "ws-victim")).toBe(true)
  })

  it("notifies the invitee in-app and by an invitation email (not 'you have been added')", async () => {
    await inviteVictim()
    expect(db.notified).toEqual([{ userId: "victim", invitationId: db.invitations[0].id }])
    expect(db.emails).toHaveLength(1)
    expect(db.emails[0].subject).toMatch(/invited you/)
  })

  it("re-inviting refreshes the one invitation instead of adding another", async () => {
    await inviteVictim()
    await inviteVictim({ role: "STAFF" })
    expect(db.invitations).toHaveLength(1)
    expect(db.invitations[0].role).toBe("STAFF")
  })

  it("a new address still joins directly, as before (new-account flow unchanged)", async () => {
    as("attacker")
    const res = await postMember(json("POST", "/api/workspaces/members", { email: "newbie@example.test", workspaceId: "ws-attacker", role: "STAFF" }))
    const body = await res.json()
    expect(res.status).toBe(201)
    expect(body.accountCreated).toBe(true)
    expect(body.member.email).toBe("newbie@example.test")
    const created = db.users.find((u) => u.email === "newbie@example.test")!
    expect(db.members.some((m) => m.userId === created.id && m.workspaceId === "ws-attacker" && m.role === "STAFF")).toBe(true)
    expect(db.invitations).toHaveLength(0)
  })

  it("is rate-limited per inviter", async () => {
    addUser("spammer"); addWorkspace("ws-spam"); addMember("spammer", "ws-spam", "ONE_ABOVE_ALL")
    as("spammer")
    const statuses: number[] = []
    for (let i = 0; i < 21; i++) {
      const res = await postMember(json("POST", "/api/workspaces/members", { email: "victim@example.test", workspaceId: "ws-spam" }))
      statuses.push(res.status)
    }
    expect(statuses.slice(0, 20).every((s) => s === 201)).toBe(true)
    expect(statuses[20]).toBe(429)
  })
})

describe("the invitee answers", () => {
  it("lists only their own pending invitations", async () => {
    await inviteVictim()
    as("victim")
    const mine = await (await myInvitations()).json()
    expect(mine.invitations).toHaveLength(1)
    expect(mine.invitations[0]).toMatchObject({ workspaceId: "ws-attacker", role: "MANAGER", suggestAbsorbPersonalWorkspace: true })
    as("other")
    expect((await (await myInvitations()).json()).invitations).toHaveLength(0)
  })

  it("someone else cannot accept or decline it", async () => {
    await inviteVictim()
    const inv = db.invitations[0]
    as("other")
    expect((await accept(json("POST", "/x", { version: 1 }), params(inv.id))).status).toBe(404)
    expect((await decline(json("POST", "/x", { version: 1 }), params(inv.id))).status).toBe(404)
    // Not even the inviter.
    as("attacker")
    expect((await accept(json("POST", "/x", { version: 1 }), params(inv.id))).status).toBe(404)
    expect(inv.status).toBe("PENDING")
    expect(db.members.some((m) => m.userId === "victim" && m.workspaceId === "ws-attacker")).toBe(false)
  })

  it("accept makes the membership with the invited role, once", async () => {
    await inviteVictim()
    const inv = db.invitations[0]
    as("victim")
    const res = await accept(json("POST", "/x", { version: 1 }), params(inv.id))
    expect(res.status).toBe(200)
    expect(db.members.find((m) => m.userId === "victim" && m.workspaceId === "ws-attacker")?.role).toBe("MANAGER")
    expect(inv.status).toBe("ACCEPTED")
    // Without a deleteWorkspaceId nothing is deleted.
    expect(db.workspaces.some((w) => w.id === "ws-victim")).toBe(true)
    expect((await accept(json("POST", "/x", { version: 1 }), params(inv.id))).status).toBe(409)
  })

  it("accept deletes the empty personal workspace only when the invitee names it", async () => {
    await inviteVictim()
    as("victim")
    const body = await (await accept(json("POST", "/x", { version: 1, deleteWorkspaceId: "ws-victim" }), params(db.invitations[0].id))).json()
    expect(body.deletedWorkspace).toEqual({ id: "ws-victim", name: "Victim's workspace" })
    expect(db.workspaces.some((w) => w.id === "ws-victim")).toBe(false)
  })

  it("decline makes no membership and cannot be accepted afterwards", async () => {
    await inviteVictim()
    const inv = db.invitations[0]
    as("victim")
    expect((await decline(json("POST", "/x", { version: 1 }), params(inv.id))).status).toBe(200)
    expect(inv.status).toBe("DECLINED")
    expect((await accept(json("POST", "/x", { version: 1 }), params(inv.id))).status).toBe(409)
    expect(db.members.some((m) => m.userId === "victim" && m.workspaceId === "ws-attacker")).toBe(false)
  })

  it("an expired invitation cannot be accepted", async () => {
    await inviteVictim()
    const inv = db.invitations[0]
    inv.expiresAt = new Date(Date.now() - 1000)
    as("victim")
    expect((await accept(json("POST", "/x", { version: 1 }), params(inv.id))).status).toBe(410)
    expect(db.members.some((m) => m.userId === "victim" && m.workspaceId === "ws-attacker")).toBe(false)
  })

  it("dies when the inviter can no longer give that role", async () => {
    await inviteVictim()
    const inv = db.invitations[0]
    db.members.find((m) => m.userId === "attacker" && m.workspaceId === "ws-attacker")!.role = "STAFF"
    as("victim")
    expect((await accept(json("POST", "/x", { version: 1 }), params(inv.id))).status).toBe(409)
    expect(inv.status).toBe("CANCELLED")
    expect(db.members.some((m) => m.userId === "victim" && m.workspaceId === "ws-attacker")).toBe(false)
  })
})

describe("the inviting side", () => {
  it("BoD / One Above All list the workspace's pending invitations without the phone number", async () => {
    await inviteVictim({ role: "STAFF" })
    as("bod")
    const res = await workspaceInvitations(json("GET", "/api/workspaces/members/invitations?workspaceId=ws-attacker"))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.invitations).toHaveLength(1)
    expect(body.invitations[0].invitee).toEqual({ id: "victim", name: "victim", email: "victim@example.test", avatar: null })
    expect(JSON.stringify(body)).not.toContain("+6282222222222")
  })

  it("Staff cannot list them", async () => {
    await inviteVictim()
    as("staff")
    expect((await workspaceInvitations(json("GET", "/api/workspaces/members/invitations?workspaceId=ws-attacker"))).status).toBe(403)
  })

  it("cancel: a BoD cannot cancel a role at their own level, One Above All can; outsiders get 404", async () => {
    await inviteVictim({ role: "BOD" })
    const inv = db.invitations[0]
    as("other")
    expect((await cancel(json("DELETE", "/x?version=1"), params(inv.id))).status).toBe(404)
    as("staff")
    expect((await cancel(json("DELETE", "/x?version=1"), params(inv.id))).status).toBe(403)
    as("bod")
    expect((await cancel(json("DELETE", "/x?version=1"), params(inv.id))).status).toBe(403)
    as("attacker")
    expect((await cancel(json("DELETE", "/x?version=1"), params(inv.id))).status).toBe(200)
    expect(inv.status).toBe("CANCELLED")
    as("victim")
    expect((await accept(json("POST", "/x", { version: 1 }), params(inv.id))).status).toBe(409)
  })
})

describe("POST /api/teams add-member: the same hole, through a team", () => {
  beforeEach(() => {
    db.teams.push({ id: "team-a", name: "Crew", workspaceId: "ws-attacker" })
    addUser("manager"); addMember("manager", "ws-attacker", "MANAGER", new Date("2026-01-03T00:00:00Z"))
  })
  const addToTeam = (body: Record<string, unknown>) => teamsPost(json("POST", "/api/teams", { action: "add-member", teamId: "team-a", ...body }))

  it("an existing account outside the workspace is invited, not made a WorkspaceMember or team member", async () => {
    as("attacker")
    const res = await addToTeam({ userId: "victim" })
    const body = await res.json()
    expect(res.status).toBe(201)
    expect(body.added).toBe(0)
    expect(body.invited.map((u: { id: string }) => u.id)).toEqual(["victim"])
    expect(db.members.some((m) => m.userId === "victim" && m.workspaceId === "ws-attacker")).toBe(false)
    expect(db.teamMembers.some((m) => m.userId === "victim")).toBe(false)
    expect(db.invitations).toHaveLength(1)
    expect(db.invitations[0]).toMatchObject({ workspaceId: "ws-attacker", inviteeId: "victim", role: "STAFF", status: "PENDING" })
    expect(db.notified.map((n) => n.userId)).toEqual(["victim"])
  })

  it("the same by email", async () => {
    as("attacker")
    const res = await addToTeam({ email: "VICTIM@example.test" })
    expect(res.status).toBe(201)
    expect(db.members.some((m) => m.userId === "victim" && m.workspaceId === "ws-attacker")).toBe(false)
    expect(db.invitations.map((i) => i.inviteeId)).toEqual(["victim"])
  })

  it("a Manager (below the invite tier) is refused for a non-member and nothing is written", async () => {
    as("manager")
    const res = await addToTeam({ userIds: ["victim", "staff"] })
    expect(res.status).toBe(403)
    expect(db.members.some((m) => m.userId === "victim" && m.workspaceId === "ws-attacker")).toBe(false)
    expect(db.teamMembers).toHaveLength(0)
    expect(db.invitations).toHaveLength(0)
  })

  it("someone already in the workspace is added to the team as before", async () => {
    as("manager")
    const res = await addToTeam({ userId: "staff" })
    const body = await res.json()
    expect(res.status).toBe(201)
    expect(body.added).toBe(1)
    expect(db.teamMembers).toEqual([{ teamId: "team-a", userId: "staff" }])
    expect(db.invitations).toHaveLength(0)
  })

  it("a brand-new address still joins workspace and team directly (unchanged)", async () => {
    as("manager")
    const res = await addToTeam({ email: "fresh@example.test" })
    expect(res.status).toBe(201)
    const created = db.users.find((u) => u.email === "fresh@example.test")!
    expect(db.members.some((m) => m.userId === created.id && m.workspaceId === "ws-attacker")).toBe(true)
    expect(db.teamMembers.some((m) => m.userId === created.id)).toBe(true)
  })
})

describe("Control Room (POST /api/admin/users/[userId]/workspace-memberships): admins need consent too", () => {
  const add = (userId: string, body: Record<string, unknown>) =>
    controlRoomAdd(json("POST", `/api/admin/users/${userId}/workspace-memberships`, body), { params: Promise.resolve({ userId }) })

  it("an existing account gets a pending invitation, not a membership", async () => {
    as("attacker")
    const res = await add("victim", { workspaceId: "ws-attacker", role: "MANAGER" })
    const body = await res.json()
    expect(res.status).toBe(201)
    expect(body.status).toBe("pending")
    expect(body.membership).toBeNull()
    expect(body.invitation).toMatchObject({ role: "MANAGER", version: 1, status: "PENDING" })
    expect(db.members.some((m) => m.userId === "victim" && m.workspaceId === "ws-attacker")).toBe(false)
    expect(db.invitations.map((i) => [i.inviteeId, i.workspaceId, i.role])).toEqual([["victim", "ws-attacker", "MANAGER"]])
    expect(db.notified.map((n) => n.userId)).toEqual(["victim"])
  })

  it("still refuses a caller below BoD in that workspace, writing nothing", async () => {
    as("staff")
    expect((await add("victim", { workspaceId: "ws-attacker", role: "STAFF" })).status).toBe(403)
    expect(db.invitations).toHaveLength(0)
  })
})

describe("POST /api/teams link-project: stale team rows do not bring anyone back", () => {
  it("creates no WorkspaceMember for a team member who is no longer in the workspace", async () => {
    db.teams.push({ id: "team-a", name: "Crew", workspaceId: "ws-attacker" })
    db.projects.push({ id: "p-1", workspaceId: "ws-attacker" })
    // "victim" was removed from ws-attacker (or never in it) but still has a TeamMember row.
    db.teamMembers.push({ teamId: "team-a", userId: "victim" }, { teamId: "team-a", userId: "staff" })
    as("attacker")
    const res = await teamsPost(json("POST", "/api/teams", { action: "link-project", teamId: "team-a", projectId: "p-1" }))
    expect(res.status).toBe(201)
    expect(db.members.some((m) => m.userId === "victim" && m.workspaceId === "ws-attacker")).toBe(false)
  })

  it("syncTeamProjectAccess grants the project only to team members still in the workspace", async () => {
    const { syncTeamProjectAccess } = await vi.importActual<typeof import("@/lib/team-sync")>("@/lib/team-sync")
    const created: Array<{ userId: string }> = []
    const inWs = new Set(["staff"])
    const fake = {
      team: { findUnique: async () => ({ workspaceId: "ws-attacker" }) },
      teamMember: {
        findMany: async ({ where }: { where: { user?: { workspaceMembers: { some: { workspaceId: string } } } } }) =>
          [{ userId: "staff" }, { userId: "victim" }].filter((r) => !where.user || inWs.has(r.userId)),
      },
      projectMember: {
        findMany: async () => [],
        createMany: async ({ data }: { data: Array<{ userId: string }> }) => { created.push(...data); return { count: data.length } },
        updateMany: async () => ({ count: 0 }),
      },
    }
    await syncTeamProjectAccess("team-a", "p-1", fake as never)
    expect(created.map((r) => r.userId)).toEqual(["staff"])
  })
})

describe("an invitation's version: nobody accepts a role they never saw", () => {
  it("a re-invite bumps the version; accepting the version seen before is refused and joins nobody", async () => {
    await inviteVictim({ role: "STAFF" })
    as("victim")
    const seen = (await (await myInvitations()).json()).invitations[0]
    expect(seen).toMatchObject({ role: "STAFF", version: 1 })
    await inviteVictim({ role: "MANAGER" }) // same row, same id, new role
    expect(db.invitations[0].id).toBe(seen.id)
    expect(db.invitations[0].version).toBe(2)
    as("victim")
    const res = await accept(json("POST", "/x", { version: seen.version }), params(seen.id))
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code: "INVITATION_CHANGED", status: "changed", version: 2 })
    expect(db.members.some((m) => m.userId === "victim" && m.workspaceId === "ws-attacker")).toBe(false)
    expect(db.invitations[0].status).toBe("PENDING")
    // Accepting what is shown now gives the role shown now.
    expect((await accept(json("POST", "/x", { version: 2 }), params(seen.id))).status).toBe(200)
    expect(db.members.find((m) => m.userId === "victim" && m.workspaceId === "ws-attacker")?.role).toBe("MANAGER")
  })

  it("accept and decline without a version are refused", async () => {
    await inviteVictim()
    as("victim")
    expect((await accept(json("POST", "/x", {}), params(db.invitations[0].id))).status).toBe(400)
    expect((await decline(json("POST", "/x", {}), params(db.invitations[0].id))).status).toBe(400)
    expect(db.invitations[0].status).toBe("PENDING")
  })

  it("decline of a changed invitation is refused", async () => {
    await inviteVictim()
    await inviteVictim({ role: "STAFF" })
    as("victim")
    expect((await decline(json("POST", "/x", { version: 1 }), params(db.invitations[0].id))).status).toBe(409)
    expect(db.invitations[0].status).toBe("PENDING")
  })

  it("cancel needs the version the admin saw, and the list returns it", async () => {
    await inviteVictim({ role: "STAFF" })
    as("bod")
    const listed = (await (await workspaceInvitations(json("GET", "/api/workspaces/members/invitations?workspaceId=ws-attacker"))).json()).invitations[0]
    expect(listed.version).toBe(1)
    await inviteVictim({ role: "STAFF" })
    as("bod")
    expect((await cancel(json("DELETE", "/x"), params(listed.id))).status).toBe(400)
    expect((await cancel(json("DELETE", `/x?version=${listed.version}`), params(listed.id))).status).toBe(409)
    expect((await cancel(json("DELETE", "/x?version=2"), params(listed.id))).status).toBe(200)
  })

  it("the inviter's rights are checked against the role of the version accepted", async () => {
    // The BoD invites as Staff (allowed); a One Above All re-invites the same person as BoD (only they may).
    // If the BoD inviter were checked against an older read, a stale "Staff" check could let a BoD role through.
    as("bod")
    await postMember(json("POST", "/api/workspaces/members", { email: "victim@example.test", workspaceId: "ws-attacker", role: "STAFF" }))
    await inviteVictim({ role: "BOD" })
    expect(db.invitations[0]).toMatchObject({ role: "BOD", inviterId: "attacker", version: 2 })
    db.members.find((m) => m.userId === "attacker" && m.workspaceId === "ws-attacker")!.role = "BOD" // demoted: may no longer give BOD
    as("victim")
    expect((await accept(json("POST", "/x", { version: 2 }), params(db.invitations[0].id))).status).toBe(409)
    expect(db.invitations[0].status).toBe("CANCELLED")
    expect(db.members.some((m) => m.userId === "victim" && m.workspaceId === "ws-attacker")).toBe(false)
  })
})

const acceptDeleting = (deleteWorkspaceId: unknown, extra: Record<string, unknown> = {}) =>
  accept(json("POST", "/x", { version: 1, deleteWorkspaceId, ...extra }), params(db.invitations[0].id))
const joined = () => db.members.some((m) => m.userId === "victim" && m.workspaceId === "ws-attacker")
const exists = (wid: string) => db.workspaces.some((w) => w.id === wid)

describe("deleting a workspace on accept: consent is bound to the one workspace id the user was shown", () => {
  it("with two empty personal workspaces, consent for one deletes only that one", async () => {
    addWorkspace("ws-victim-2", "Victim's second workspace"); addMember("victim", "ws-victim-2", "ONE_ABOVE_ALL")
    await inviteVictim()
    as("victim")
    const listed = (await (await myInvitations()).json()).invitations[0]
    expect(listed.deletableWorkspaces).toEqual([
      { id: "ws-victim", name: "Victim's workspace" },
      { id: "ws-victim-2", name: "Victim's second workspace" },
    ])
    const res = await acceptDeleting("ws-victim-2")
    expect(res.status).toBe(200)
    expect((await res.json()).deletedWorkspace).toEqual({ id: "ws-victim-2", name: "Victim's second workspace" })
    expect(exists("ws-victim-2")).toBe(false)
    expect(exists("ws-victim")).toBe(true)
    expect(joined()).toBe(true)
  })

  it("the old boolean is refused: it does not say which workspace, so nothing is deleted and nobody joins", async () => {
    await inviteVictim()
    as("victim")
    const res = await accept(json("POST", "/x", { version: 1, absorbPersonalWorkspace: true }), params(db.invitations[0].id))
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe("DELETE_WORKSPACE_ID_REQUIRED")
    expect(exists("ws-victim")).toBe(true)
    expect(joined()).toBe(false)
    expect(db.invitations[0].status).toBe("PENDING")
  })

  const refusals: Array<[string, () => void, string, string]> = [
    ["someone else's workspace (not a member)", () => {}, "ws-other", "not-found"],
    ["a workspace that does not exist", () => {}, "ws-nope", "not-found"],
    ["the workspace being joined", () => {}, "ws-attacker", "invited-workspace"],
    ["a workspace the invitee is only Staff in", () => { addWorkspace("ws-lonely", "Lonely"); addMember("victim", "ws-lonely", "STAFF") }, "ws-lonely", "not-owner"],
    ["the company workspace", () => { addWorkspace("ws-org", "Company"); addMember("victim", "ws-org", "ONE_ABOVE_ALL") }, "ws-org", "protected"],
    ["a workspace with another member", () => { addMember("other", "ws-victim", "STAFF") }, "ws-victim", "not-empty"],
    ["a workspace holding a project", () => { db.projects.push({ id: "p-1", workspaceId: "ws-victim" }) }, "ws-victim", "not-empty"],
    ["a workspace holding only a Goal", () => { db.content.push({ table: "Goal", workspaceId: "ws-victim" }) }, "ws-victim", "not-empty"],
    ["a workspace holding only a DocTemplate", () => { db.content.push({ table: "DocTemplate", workspaceId: "ws-victim" }) }, "ws-victim", "not-empty"],
  ]
  for (const [what, setup, wid, reason] of refusals) {
    it(`refuses ${what}: no deletion, no accept`, async () => {
      setup()
      await inviteVictim()
      const before = db.workspaces.map((w) => w.id).sort()
      as("victim")
      const res = await acceptDeleting(wid)
      expect(res.status).toBe(409)
      expect(await res.json()).toMatchObject({ code: "DELETE_WORKSPACE_NOT_ELIGIBLE", reason, error: expect.any(String) })
      expect(db.workspaces.map((w) => w.id).sort()).toEqual(before)
      expect(joined()).toBe(false)
      expect(db.invitations[0].status).toBe("PENDING")
      expect(db.invitations[0].version).toBe(1)
    })
  }

  it("content added after the list was shown makes the accept refuse, deleting nothing", async () => {
    await inviteVictim()
    as("victim")
    const listed = (await (await myInvitations()).json()).invitations[0]
    expect(listed.deletableWorkspaces.map((w: { id: string }) => w.id)).toEqual(["ws-victim"])
    db.content.push({ table: "Goal", workspaceId: "ws-victim" })
    const res = await acceptDeleting("ws-victim")
    expect(res.status).toBe(409)
    expect(exists("ws-victim")).toBe(true)
    expect(joined()).toBe(false)
  })

  it("the list never offers a workspace with content, the company one, or one the invitee does not own", async () => {
    db.content.push({ table: "DocTemplate", workspaceId: "ws-victim" })
    addWorkspace("ws-org", "Company"); addMember("victim", "ws-org", "ONE_ABOVE_ALL")
    addWorkspace("ws-lonely", "Lonely"); addMember("victim", "ws-lonely", "STAFF")
    await inviteVictim()
    as("victim")
    expect((await (await myInvitations()).json()).invitations[0].deletableWorkspaces).toEqual([])
  })

  it("a malformed deleteWorkspaceId is refused before anything happens", async () => {
    await inviteVictim()
    as("victim")
    const res = await acceptDeleting(42)
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe("INVALID_DELETE_WORKSPACE_ID")
    expect(joined()).toBe(false)
  })
})

describe("every table with a foreign key to Workspace counts towards emptiness", () => {
  it("the blockers query covers every reference it is given, including tables added later", () => {
    const sql = workspaceBlockersSql([
      { table: '"WorkspaceMember"', column: '"workspaceId"' },
      { table: '"Goal"', column: '"workspaceId"' },
      { table: '"SomeModelAddedNextYear"', column: '"ownerWorkspaceId"' },
    ])
    expect(sql).toContain('FROM "Goal" t WHERE t."workspaceId" = $1')
    expect(sql).toContain('FROM "SomeModelAddedNextYear" t WHERE t."ownerWorkspaceId" = $1')
    // Only the invitee's own One Above All membership is allowed to remain.
    expect(sql).toContain(`FROM "WorkspaceMember" t WHERE t."workspaceId" = $1 AND NOT (t."userId" = $2 AND t."role" = 'ONE_ABOVE_ALL')`)
  })

  it("the references come from the database's foreign keys, not a list", () => {
    expect(WORKSPACE_REFERENCES_SQL).toContain("pg_constraint")
    expect(WORKSPACE_REFERENCES_SQL).toContain(`confrelid = '"Workspace"'::regclass`)
  })

  it("refuses to treat a workspace as empty when the catalog read looks wrong", () => {
    expect(() => workspaceBlockersSql([])).toThrow()
    expect(() => workspaceBlockersSql([{ table: '"Goal"', column: '"workspaceId"' }])).toThrow()
    expect(() => workspaceBlockersSql([{ table: '"WorkspaceMember"', column: '"workspaceId"' }, { table: '"X"; DROP TABLE "User"; --', column: "a" }])).toThrow()
  })
})
