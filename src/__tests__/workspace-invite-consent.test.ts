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
  status: string; absorbPersonalWorkspace: boolean; createdAt: Date; updatedAt: Date; expiresAt: Date; respondedAt: Date | null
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
}))

vi.mock("@/lib/auth", () => ({ auth: async () => (db.actor ? { user: { id: db.actor } } : null) }))
vi.mock("@/lib/audit", () => ({ logAudit: () => {} }))
vi.mock("@/lib/chat-membership", () => ({ syncUserRoomsSafe: async () => {}, syncProjectRoomSafe: async () => {} }))
vi.mock("@/lib/pipeline-access", () => ({ pipelineFlags: async () => ({ canAccessPipeline: false, pipelineProjectId: null }) }))
vi.mock("@/lib/legal/access", () => ({ hasLegalAccess: async () => false }))
vi.mock("@/lib/personal-visibility", () => ({ personalScope: async () => ({ all: true, canSee: () => true }) }))
vi.mock("@/lib/org", () => ({ orgRoleOf: async () => null, canWriteGlobalAccount: async () => false }))
vi.mock("@/lib/team-sync", () => ({ syncTeamMemberAccess: async () => {}, syncTeamProjectAccess: async () => {}, revokeTeamProjectAccess: async () => {}, revokeTeamMemberAccess: async () => {} }))
vi.mock("@/lib/workspace-defaults", () => ({ getPrimaryWorkspaceDefaults: async () => ({}) }))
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
      findMany: async ({ where }: { where: W }) =>
        db.members.filter((x) => memberMatch(x, where)).sort(byJoined).map((m) => {
          const w = ws(m.workspaceId)
          return {
            ...memberRow(m),
            workspace: { ...w, _count: { members: db.members.filter((y) => y.workspaceId === w.id).length, projects: w.projects, teams: w.teams, attendanceRecords: w.attendanceRecords, vaultItems: w.vaultItems } },
          }
        }),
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
      createMany: async ({ data }: { data: Array<{ teamId: string; userId: string }> }) => {
        for (const d of data) if (!db.teamMembers.some((x) => x.teamId === d.teamId && x.userId === d.userId)) db.teamMembers.push({ teamId: d.teamId, userId: d.userId })
        return { count: data.length }
      },
    },
    workspaceInvitation: {
      upsert: async ({ where, create, update }: { where: { workspaceId_inviteeId: { workspaceId: string; inviteeId: string } }; create: Partial<Invitation>; update: Partial<Invitation> }) => {
        const k = where.workspaceId_inviteeId
        const hit = db.invitations.find((i) => i.workspaceId === k.workspaceId && i.inviteeId === k.inviteeId)
        if (hit) { Object.assign(hit, update, { updatedAt: new Date() }); return hit }
        const row = { id: id("inv"), createdAt: new Date(), updatedAt: new Date(), respondedAt: null, ...create } as Invitation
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
    },
  }
  Object.assign(prisma, { $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma) })
  return { default: prisma, prisma }
})

import { GET as getMembers, POST as postMember } from "@/app/api/workspaces/members/route"
import { GET as myInvitations } from "@/app/api/workspaces/invitations/route"
import { POST as accept } from "@/app/api/workspaces/invitations/[invitationId]/accept/route"
import { POST as decline } from "@/app/api/workspaces/invitations/[invitationId]/decline/route"
import { GET as workspaceInvitations } from "@/app/api/workspaces/members/invitations/route"
import { DELETE as cancel } from "@/app/api/workspaces/members/invitations/[invitationId]/route"
import { POST as teamsPost } from "@/app/api/teams/route"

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
    expect((await accept(json("POST", "/x", {}), params(inv.id))).status).toBe(404)
    expect((await decline(json("POST", "/x"), params(inv.id))).status).toBe(404)
    // Not even the inviter.
    as("attacker")
    expect((await accept(json("POST", "/x", {}), params(inv.id))).status).toBe(404)
    expect(inv.status).toBe("PENDING")
    expect(db.members.some((m) => m.userId === "victim" && m.workspaceId === "ws-attacker")).toBe(false)
  })

  it("accept makes the membership with the invited role, once", async () => {
    await inviteVictim()
    const inv = db.invitations[0]
    as("victim")
    const res = await accept(json("POST", "/x", {}), params(inv.id))
    expect(res.status).toBe(200)
    expect(db.members.find((m) => m.userId === "victim" && m.workspaceId === "ws-attacker")?.role).toBe("MANAGER")
    expect(inv.status).toBe("ACCEPTED")
    // Without the invitee's own absorb choice the personal workspace stays.
    expect(db.workspaces.some((w) => w.id === "ws-victim")).toBe(true)
    expect((await accept(json("POST", "/x", {}), params(inv.id))).status).toBe(409)
  })

  it("accept absorbs the empty personal workspace only when the invitee asks", async () => {
    await inviteVictim()
    as("victim")
    const body = await (await accept(json("POST", "/x", { absorbPersonalWorkspace: true }), params(db.invitations[0].id))).json()
    expect(body.absorbed).toEqual(["Victim's workspace"])
    expect(db.workspaces.some((w) => w.id === "ws-victim")).toBe(false)
  })

  it("decline makes no membership and cannot be accepted afterwards", async () => {
    await inviteVictim()
    const inv = db.invitations[0]
    as("victim")
    expect((await decline(json("POST", "/x"), params(inv.id))).status).toBe(200)
    expect(inv.status).toBe("DECLINED")
    expect((await accept(json("POST", "/x", {}), params(inv.id))).status).toBe(409)
    expect(db.members.some((m) => m.userId === "victim" && m.workspaceId === "ws-attacker")).toBe(false)
  })

  it("an expired invitation cannot be accepted", async () => {
    await inviteVictim()
    const inv = db.invitations[0]
    inv.expiresAt = new Date(Date.now() - 1000)
    as("victim")
    expect((await accept(json("POST", "/x", {}), params(inv.id))).status).toBe(410)
    expect(db.members.some((m) => m.userId === "victim" && m.workspaceId === "ws-attacker")).toBe(false)
  })

  it("dies when the inviter can no longer give that role", async () => {
    await inviteVictim()
    const inv = db.invitations[0]
    db.members.find((m) => m.userId === "attacker" && m.workspaceId === "ws-attacker")!.role = "STAFF"
    as("victim")
    expect((await accept(json("POST", "/x", {}), params(inv.id))).status).toBe(409)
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
    expect((await cancel(json("DELETE", "/x"), params(inv.id))).status).toBe(404)
    as("staff")
    expect((await cancel(json("DELETE", "/x"), params(inv.id))).status).toBe(403)
    as("bod")
    expect((await cancel(json("DELETE", "/x"), params(inv.id))).status).toBe(403)
    as("attacker")
    expect((await cancel(json("DELETE", "/x"), params(inv.id))).status).toBe(200)
    expect(inv.status).toBe("CANCELLED")
    as("victim")
    expect((await accept(json("POST", "/x", {}), params(inv.id))).status).toBe(409)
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
