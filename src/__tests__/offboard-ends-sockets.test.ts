// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

// Offboarding bumps the person's sessionVersion inside its transaction (lib/offboarding.ts); after the commit
// the route must also close their open realtime sockets (SESSIONS_ENDED, lib/user-sessions.ts), and only then.

const m = vi.hoisted(() => ({
  endLiveSockets: vi.fn(),
  offboard: vi.fn(),
}))

vi.mock("@/lib/user-sessions", () => ({ endLiveSockets: m.endLiveSockets }))
vi.mock("@/lib/admin-access", () => ({
  getAdminSessionContext: async () => ({ session: { user: { id: "u-boss" } }, context: { user: { id: "u-boss" }, orgRole: "ONE_ABOVE_ALL" } }),
}))
vi.mock("@/lib/audit", () => ({ logAudit: async () => {} }))
vi.mock("@/lib/chat-membership", () => ({ syncUserRoomsSafe: async () => {} }))
vi.mock("@/lib/notification-service", () => ({ forgetRecipientState: () => {} }))
vi.mock("@/lib/offboarding", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/offboarding")>()),
  offboardAuthorityError: () => null,
  offboardUser: m.offboard,
}))
vi.mock("@/lib/prisma", () => {
  const prisma = {
    user: {
      findUnique: async () => ({ id: "u-leaver", deactivatedAt: null, workspaceMembers: [{ role: "STAFF" }] }),
    },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
  }
  return { default: prisma, prisma }
})

import { POST } from "@/app/api/admin/users/[userId]/offboard/route"
import { OffboardRefused } from "@/lib/offboarding"

function call() {
  const req = new NextRequest("http://localhost/api/admin/users/u-leaver/offboard", {
    method: "POST",
    body: JSON.stringify({ reason: "RESIGNED" }),
  })
  return POST(req, { params: Promise.resolve({ userId: "u-leaver" }) })
}

beforeEach(() => {
  m.endLiveSockets.mockReset()
  m.offboard.mockReset()
})

describe("offboarding ends the person's live sockets", () => {
  it("after the transaction commits, every session of theirs is ended", async () => {
    m.offboard.mockResolvedValue({
      user: { id: "u-leaver", name: "Leaver" }, leftAt: new Date(), lastWorkingDay: "2026-12-09", workspaces: [], removed: {},
      approverEdgesCleared: [], pendingRequests: 0, autoDeductionsCanceled: 0, openTasks: 0,
    })
    const res = await call()
    expect(res.status).toBe(200)
    expect(m.endLiveSockets).toHaveBeenCalledWith("u-leaver", { exceptSid: null })
  })

  it("a refused offboarding ends nothing", async () => {
    m.offboard.mockRejectedValue(new OffboardRefused(409, "ALREADY_OFFBOARDED", "x"))
    const res = await call()
    expect(res.status).toBe(409)
    expect(m.endLiveSockets).not.toHaveBeenCalled()
  })
})
