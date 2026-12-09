// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

// Task edits are authorised in the project context the client names (`projectContextId`). That context must
// be a project the task lives in (its own, or a linked placement); a context the caller can edit but the
// task is not linked to must be refused before anything is written (lib/task-update.ts).

type Placement = { id: string; projectId: string; taskListId: string | null; position: number }
type TaskRow = {
  id: string
  title: string
  description?: string | null
  status: string
  taskListId: string
  tags: string[]
  assigneeIds: string[]
  projectId: string
  placements: Placement[]
}

const m = vi.hoisted(() => ({
  tasks: new Map<string, TaskRow>(),
  /** userId → project ids the user may edit (MEMBER or above). */
  editable: new Map<string, Set<string>>(),
  writes: [] as string[],
  sessionUser: { id: "attacker", name: "Attacker" } as { id: string; name: string },
}))

function existingOf(t: TaskRow) {
  return {
    id: t.id,
    title: t.title,
    description: t.description ?? null,
    status: t.status,
    priority: "NONE",
    dueDate: null,
    startDate: null,
    estimatedHours: null,
    actualHours: null,
    tags: [...t.tags],
    isRecurring: false,
    recurPattern: null,
    taskType: "TASK",
    taskListId: t.taskListId,
    position: 0,
    parentId: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    taskList: { id: t.taskListId, name: "List", projectId: t.projectId, taskStatus: null, project: { id: t.projectId, name: "Project" } },
    assignees: t.assigneeIds.map((userId) => ({ userId })),
    customFieldValues: [],
    taskProjects: t.placements.map((p) => ({ ...p })),
  }
}

vi.mock("@/lib/prisma", () => {
  const record = (what: string) => m.writes.push(what)
  const db = {
    task: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        const t = m.tasks.get(where.id)
        return t ? existingOf(t) : null
      },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        record(`task.update:${where.id}`)
        const t = m.tasks.get(where.id)!
        if (typeof data.title === "string") t.title = data.title
        if (data.description !== undefined) t.description = data.description as string | null
        if (typeof data.status === "string") t.status = data.status
        if (typeof data.taskListId === "string") t.taskListId = data.taskListId
        return existingOf(t)
      },
      updateMany: async ({ where, data }: { where: { id: string }; data: { status: string } }) => {
        record(`task.updateMany:${where.id}`)
        const t = m.tasks.get(where.id)
        if (!t || t.status === "DONE") return { count: 0 }
        t.status = data.status
        return { count: 1 }
      },
      create: async () => {
        record("task.create")
        return { id: "new", createdAt: new Date() }
      },
    },
    taskList: {
      findFirst: async ({ where }: { where: { id: string; projectId: string } }) => {
        // Sections are named "<projectId>-list" in this fixture.
        return where.id === `${where.projectId}-list` ? { id: where.id, taskStatus: null } : null
      },
      findMany: async () => [],
    },
    taskProject: {
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        record(`taskProject.update:${where.id}`)
        for (const t of m.tasks.values()) {
          const p = t.placements.find((x) => x.id === where.id)
          if (p && typeof data.taskListId === "string") p.taskListId = data.taskListId
        }
        return {}
      },
    },
    taskAssignee: {
      findMany: async ({ where }: { where: { taskId: string } }) => (m.tasks.get(where.taskId)?.assigneeIds ?? []).map((userId) => ({ userId })),
      deleteMany: async ({ where }: { where: { taskId: string; userId: { in: string[] } } }) => {
        record(`taskAssignee.deleteMany:${where.taskId}`)
        const t = m.tasks.get(where.taskId)!
        t.assigneeIds = t.assigneeIds.filter((id) => !where.userId.in.includes(id))
        return { count: 0 }
      },
      createMany: async ({ data }: { data: { taskId: string; userId: string }[] }) => {
        record("taskAssignee.createMany")
        for (const row of data) m.tasks.get(row.taskId)?.assigneeIds.push(row.userId)
        return { count: data.length }
      },
    },
    taskFollower: { createMany: async () => (record("taskFollower.createMany"), { count: 0 }) },
    activityLog: { create: async () => (record("activityLog.create"), {}) },
    formSubmission: { findUnique: async () => null },
    customFieldValue: { createMany: async () => (record("customFieldValue.createMany"), { count: 0 }) },
    $queryRaw: async () => [],
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db),
  }
  return { default: db, prisma: db }
})

vi.mock("@/lib/rbac", () => ({
  checkProjectAccess: async (userId: string, projectId: string) => ({ allowed: m.editable.get(userId)?.has(projectId) ?? false }),
}))
// A pre-UUIDv7 project id still held by an old client resolves to the converted one.
vi.mock("@/lib/legacy-ids", () => ({
  resolveLegacyId: async (id: string) => (id === "legacy-proj-a" ? "proj-a" : id),
}))
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn() }))
vi.mock("@/lib/automation-engine", () => ({ runAutomations: vi.fn(async () => {}) }))
vi.mock("@/lib/socket-emitter", () => ({ emitTaskUpdated: vi.fn() }))
vi.mock("@/lib/notification-service", () => ({
  notifyTaskAssigned: vi.fn(async () => {}),
  notifyTaskCompleted: vi.fn(async () => {}),
  notifySubmissionStatus: vi.fn(async () => {}),
}))
vi.mock("@/lib/gamification", () => ({ bumpStreak: vi.fn(async () => {}) }))
vi.mock("@/lib/custom-field-sync", () => ({ seedTaskCustomFieldValues: vi.fn(async () => {}) }))
vi.mock("@/lib/collab-rooms", () => ({ flushLiveRoom: vi.fn(async () => ({ flushed: false, replaced: null })) }))
vi.mock("@/lib/auth", () => ({ auth: async () => ({ user: m.sessionUser }) }))
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: () => ({ allowed: true, resetAt: 0 }), rateLimitResponse: vi.fn() }))

import { applyTaskUpdate } from "@/lib/task-update"
import { notifyTaskAssigned } from "@/lib/notification-service"
import { flushLiveRoom } from "@/lib/collab-rooms"
import { logAudit } from "@/lib/audit"
import { POST as batchMove } from "@/app/api/tasks/batch-move/route"

const request = () => new NextRequest("http://localhost/api/tasks/x", { method: "PATCH" })
const patch = (userId: string, taskId: string, body: Record<string, unknown>) =>
  applyTaskUpdate({ request: request(), session: { user: { id: userId, name: userId } }, taskId, body })

beforeEach(() => {
  m.writes = []
  vi.mocked(notifyTaskAssigned).mockClear()
  vi.mocked(flushLiveRoom).mockClear()
  vi.mocked(logAudit).mockClear()
  m.tasks = new Map([
    // Another workspace's task: own project B, not linked to A.
    ["task-b", { id: "task-b", title: "Victim title", status: "TODO", taskListId: "proj-b-list", tags: [], assigneeIds: ["owner-b"], projectId: "proj-b", placements: [] }],
    // A task of project C that is genuinely linked into project A.
    ["task-c", {
      id: "task-c", title: "Linked title", status: "TODO", taskListId: "proj-c-list", tags: [], assigneeIds: [], projectId: "proj-c",
      placements: [{ id: "tp-ca", projectId: "proj-a", taskListId: null, position: 0 }],
    }],
  ])
  m.editable = new Map([
    ["attacker", new Set(["proj-a"])],
    ["owner-b", new Set(["proj-b"])],
  ])
  m.sessionUser = { id: "attacker", name: "Attacker" }
})

describe("task edit in a project context the task is not linked to", () => {
  it("is refused with 404 and nothing is written", async () => {
    const before = structuredClone(m.tasks.get("task-b"))
    const res = await patch("attacker", "task-b", {
      projectContextId: "proj-a",
      title: "Overwritten",
      status: "DONE",
      assigneeIds: ["attacker"],
      addTags: ["x"],
    })
    expect(res.status).toBe(404)
    expect((await res.json()).error).toBe("Task is not linked to the selected project")
    expect(m.writes).toEqual([])
    expect(m.tasks.get("task-b")).toEqual(before)
    expect(notifyTaskAssigned).not.toHaveBeenCalled()
  })

  it("is refused for a pre-UUIDv7 id of the caller's project too", async () => {
    const res = await patch("attacker", "task-b", { projectContextId: "legacy-proj-a", title: "Overwritten" })
    expect(res.status).toBe(404)
    expect(m.writes).toEqual([])
    expect(m.tasks.get("task-b")!.title).toBe("Victim title")
  })

  it("without a context, the task's own project decides (403 for a non-member)", async () => {
    const res = await patch("attacker", "task-b", { title: "Overwritten" })
    expect(res.status).toBe(403)
    expect(m.writes).toEqual([])
  })

  it("batch-move refuses every such task and writes nothing", async () => {
    const res = await batchMove(new NextRequest("http://localhost/api/tasks/batch-move", {
      method: "POST",
      body: JSON.stringify({ taskIds: ["task-b"], projectContextId: "proj-a", status: "DONE" }),
    }))
    expect(res.status).toBe(200)
    const out = await res.json()
    expect(out.moved).toEqual([])
    expect(out.failed).toEqual([{ id: "task-b", error: "Task is not linked to the selected project" }])
    expect(m.writes).toEqual([])
    expect(m.tasks.get("task-b")!.status).toBe("TODO")
  })
})

describe("legitimate edits are unchanged", () => {
  it("a task linked to the caller's project can be edited through that project", async () => {
    const res = await patch("attacker", "task-c", { projectContextId: "proj-a", title: "Edited", taskListId: "proj-a-list" })
    expect(res.status).toBe(200)
    expect(m.tasks.get("task-c")!.title).toBe("Edited")
    // The section is the linked placement's, not the task's own.
    expect(m.tasks.get("task-c")!.placements[0].taskListId).toBe("proj-a-list")
    expect(m.tasks.get("task-c")!.taskListId).toBe("proj-c-list")
  })

  it("the legacy id of a linked project still works", async () => {
    const res = await patch("attacker", "task-c", { projectContextId: "legacy-proj-a", title: "Edited again" })
    expect(res.status).toBe(200)
    expect(m.tasks.get("task-c")!.title).toBe("Edited again")
  })

  it("a member of the task's own project edits it with that project as context", async () => {
    const res = await patch("owner-b", "task-b", { projectContextId: "proj-b", title: "Owner edit" })
    expect(res.status).toBe(200)
    expect(m.tasks.get("task-b")!.title).toBe("Owner edit")
  })

  it("batch-move still moves a linked task through the linked project", async () => {
    const res = await batchMove(new NextRequest("http://localhost/api/tasks/batch-move", {
      method: "POST",
      body: JSON.stringify({ taskIds: ["task-c", "task-b"], projectContextId: "proj-a", taskListId: "proj-a-list" }),
    }))
    const out = await res.json()
    expect(out.moved).toEqual(["task-c"])
    expect(out.failed.map((f: { id: string }) => f.id)).toEqual(["task-b"])
    expect(m.tasks.get("task-c")!.placements[0].taskListId).toBe("proj-a-list")
    expect(m.tasks.get("task-b")!.taskListId).toBe("proj-b-list")
  })
})

// A pending live block-editor edit is saved before a text description is written (race audit H9). That save
// writes another person's edit, so a refused request must not trigger it.
describe("live editor flush runs only for an authorised edit", () => {
  it("is not triggered by a request with an unlinked project context", async () => {
    const res = await patch("attacker", "task-b", { projectContextId: "proj-a", description: "x" })
    expect(res.status).toBe(404)
    expect(flushLiveRoom).not.toHaveBeenCalled()
  })

  it("is not triggered by a request without edit access", async () => {
    const res = await patch("attacker", "task-b", { description: "x" })
    expect(res.status).toBe(403)
    expect(flushLiveRoom).not.toHaveBeenCalled()
  })

  it("still runs for an allowed edit, and the audit row's old value is the flushed text", async () => {
    m.tasks.get("task-b")!.description = "stored"
    vi.mocked(flushLiveRoom).mockImplementationOnce(async () => {
      m.tasks.get("task-b")!.description = "typed live"
      return { flushed: true, replaced: "typed live" }
    })
    const res = await patch("owner-b", "task-b", { description: "from the app" })
    expect(res.status).toBe(200)
    expect(flushLiveRoom).toHaveBeenCalledWith("taskbody:task-b")
    expect(m.tasks.get("task-b")!.description).toBe("from the app")
    const audit = vi.mocked(logAudit).mock.calls[0][0] as unknown as { metadata: { changes: Record<string, { from: unknown; to: unknown }>; replacedLiveText?: string } }
    expect(audit.metadata.changes.description).toEqual({ from: "typed live", to: "from the app" })
    expect(audit.metadata.replacedLiveText).toBe("typed live")
  })

  it("still runs for an edit through a linked project", async () => {
    const res = await patch("attacker", "task-c", { projectContextId: "proj-a", description: "linked edit" })
    expect(res.status).toBe(200)
    expect(flushLiveRoom).toHaveBeenCalledWith("taskbody:task-c")
  })
})
