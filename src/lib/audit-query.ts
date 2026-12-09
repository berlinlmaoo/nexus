import prisma from '@/lib/prisma'
import { ORG_WORKSPACE_ID } from '@/lib/org'
import type { Prisma } from '@/generated/prisma/client'
import type { AuditIdKind, AuditIdSets, AuditNames } from '@/lib/audit-describe'

/**
 * Who may read the audit log, and which rows. Shared by GET /api/audit and GET /api/audit/[id] so the
 * two can never disagree: a row the list would not show is a 404 on the detail endpoint too.
 *
 * Caller must hold an admin-tier role IN THE COMPANY WORKSPACE (ORG_WORKSPACE_ID), as lib/admin-access.ts
 * decides every other Control Room power. A role in any other workspace grants nothing here: every sign-up
 * is ONE_ABOVE_ALL of their own workspace and can add existing accounts to it, and AuditLog rows carry no
 * workspace, so scoping by "actors in my admin workspaces" would expose what those people did anywhere,
 * company included. Rows are scoped to actors who are members of the company workspace. The company
 * workspace's ONE_ABOVE_ALL sees everything.
 *
 * Restore (POST /api/audit/[id]/restore) is narrower: BoD and One Above All of the company workspace only
 * (owner, 16 Oct 2026). `restoreScope` is null when the caller may restore nothing (a Manager).
 */
export type AuditAccess =
  | { ok: false }
  | { ok: true; allSeeing: boolean; scope: Prisma.AuditLogWhereInput; restoreScope: Prisma.AuditLogWhereInput | null }

export async function resolveAuditAccess(userId: string): Promise<AuditAccess> {
  const memberships = await prisma.workspaceMember.findMany({
    where: { userId },
    select: { workspaceId: true, role: true },
  })

  // Only the role in the COMPANY workspace counts; roles in any other workspace are ignored.
  const orgRole = memberships.find((m) => m.workspaceId === ORG_WORKSPACE_ID)?.role ?? null
  const isAllSeeing = orgRole === 'ONE_ABOVE_ALL'
  const isOrgAuditAdmin = isAllSeeing || orgRole === 'BOD' || orgRole === 'MANAGER'

  if (!isOrgAuditAdmin) return { ok: false }

  // Scope to actors inside the company workspace unless they're the all-seeing One Above All.
  const orgActorsScope: Prisma.AuditLogWhereInput = {
    user: { workspaceMembers: { some: { workspaceId: ORG_WORKSPACE_ID } } },
  }
  const scope: Prisma.AuditLogWhereInput = isAllSeeing ? {} : orgActorsScope
  const restoreScope: Prisma.AuditLogWhereInput | null = isAllSeeing
    ? {}
    : orgRole === 'BOD'
      ? orgActorsScope
      : null
  return { ok: true, allSeeing: isAllSeeing, scope, restoreScope }
}

const MAX_IDS_PER_KIND = 200

/**
 * id → name for every id a row mentions: at most one query per kind, all in parallel, and none for a
 * kind the row does not mention. A lookup that fails leaves that kind unresolved (ids show as ids)
 * instead of failing the request.
 */
export async function resolveAuditNames(ids: AuditIdSets): Promise<AuditNames> {
  const take = (kind: AuditIdKind) => (ids[kind] ?? []).slice(0, MAX_IDS_PER_KIND)
  const toMap = (rows: Array<{ id: string; name?: string | null; title?: string | null; email?: string | null }>) => {
    const out: Record<string, string> = {}
    for (const r of rows) {
      const label = r.name ?? r.title ?? r.email
      if (label) out[r.id] = label
    }
    return out
  }
  const run = async <T extends { id: string }>(
    kind: AuditIdKind,
    query: (list: string[]) => Promise<T[]>,
  ): Promise<[AuditIdKind, Record<string, string>]> => {
    const list = take(kind)
    if (list.length === 0) return [kind, {}]
    try {
      return [kind, toMap((await query(list)) as Array<{ id: string; name?: string | null; title?: string | null; email?: string | null }>)]
    } catch {
      return [kind, {}]
    }
  }

  const pairs = await Promise.all([
    run('user', (list) => prisma.user.findMany({ where: { id: { in: list } }, select: { id: true, name: true, email: true } })),
    run('task', (list) => prisma.task.findMany({ where: { id: { in: list } }, select: { id: true, title: true } })),
    run('project', (list) => prisma.project.findMany({ where: { id: { in: list } }, select: { id: true, name: true } })),
    run('customField', (list) => prisma.customField.findMany({ where: { id: { in: list } }, select: { id: true, name: true } })),
    run('office', (list) => prisma.officeLocation.findMany({ where: { id: { in: list } }, select: { id: true, name: true } })),
    run('form', (list) => prisma.form.findMany({ where: { id: { in: list } }, select: { id: true, name: true } })),
    run('taskList', (list) => prisma.taskList.findMany({ where: { id: { in: list } }, select: { id: true, name: true } })),
    run('workspace', (list) => prisma.workspace.findMany({ where: { id: { in: list } }, select: { id: true, name: true } })),
    run('team', (list) => prisma.team.findMany({ where: { id: { in: list } }, select: { id: true, name: true } })),
  ])
  const names: AuditNames = {}
  for (const [kind, map] of pairs) names[kind] = map
  return names
}
