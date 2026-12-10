/**
 * Workspace invitations (owner, 9 Dec 2026), the pure part: request paths and bodies, and how a server answer is
 * read. No React, no fetch, so invitation-outcome.test.mjs runs it with plain node, and the iOS port
 * (APIClient.swift / InvitationsView.swift) follows the same cases.
 */

/** Why an accept, decline or cancel was refused. The server contract branches on the HTTP status; only a 409 says more. */
export type InvitationRefusal =
  | "gone" | "expired" | "changed" | "accepted" | "declined" | "cancelled" | "invalid" | "version-required"
  // Delete on accept (PR #8 round 4). Nothing was accepted or deleted, and the invitation is still pending.
  | "delete-not-eligible" | "delete-id-invalid";

export function invitationRefusal(status: number, payload: unknown): InvitationRefusal | null {
  const p = (payload && typeof payload === "object" ? payload : {}) as { status?: unknown; code?: unknown };
  if (status === 404) return "gone";
  if (status === 410) return "expired";
  if (status === 400 && p.code === "VERSION_REQUIRED") return "version-required";
  if (status === 400 && (p.code === "INVALID_DELETE_WORKSPACE_ID" || p.code === "DELETE_WORKSPACE_ID_REQUIRED")) return "delete-id-invalid";
  if (status !== 409) return null;
  if (p.code === "DELETE_WORKSPACE_NOT_ELIGIBLE") return "delete-not-eligible";
  // Re-invited with another role or expiry since it was shown: reload and show it again, never retry blindly.
  if (p.code === "INVITATION_CHANGED") return "changed";
  if (p.status === "accepted" || p.status === "declined" || p.status === "cancelled") return p.status;
  // "No longer valid" (the inviter may no longer give that role) and a lost race carry only { error }.
  return "invalid";
}

export const invitationPaths = {
  mine: "/api/workspaces/invitations",
  accept: (id: string) => `/api/workspaces/invitations/${encodeURIComponent(id)}/accept`,
  decline: (id: string) => `/api/workspaces/invitations/${encodeURIComponent(id)}/decline`,
  ofWorkspace: (workspaceId?: string) => `/api/workspaces/members/invitations${workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ""}`,
  cancel: (id: string, version: number) => `/api/workspaces/members/invitations/${encodeURIComponent(id)}?version=${encodeURIComponent(String(version))}`,
};

/**
 * A refusal after which the invitation is still pending at the same version: it stays on screen as it is, so the
 * person can accept again without deleting anything.
 */
export function keepsInvitation(r: InvitationRefusal | null): boolean {
  return r === "delete-not-eligible" || r === "delete-id-invalid";
}

/** Accept body: the version the person was shown, plus the one workspace they agreed to delete, only when they did. */
export function acceptBody(version: number, deleteWorkspaceId: string | null | undefined): { version: number; deleteWorkspaceId?: string } {
  return deleteWorkspaceId ? { version, deleteWorkspaceId } : { version };
}

export type DeletableWorkspace = { id: string; name: string };

/**
 * How the "also delete my empty workspace" choice is offered: not at all, one checkbox, or a pick of one (or none)
 * when several are offered.
 */
export function deleteChoiceKind(deletable: readonly DeletableWorkspace[] | null | undefined): "none" | "one" | "many" {
  const n = deletable?.length ?? 0;
  return n === 0 ? "none" : n === 1 ? "one" : "many";
}

/** Pre-ticked only when the inviter suggested it AND exactly one workspace is offered; otherwise nothing is chosen. */
export function initialDeleteChoice(inv: { suggestAbsorbPersonalWorkspace?: boolean | null; deletableWorkspaces?: readonly DeletableWorkspace[] | null }): string | null {
  const list = inv.deletableWorkspaces ?? [];
  return inv.suggestAbsorbPersonalWorkspace === true && list.length === 1 ? list[0].id : null;
}

/**
 * The id to send, only when it is one of the offered workspaces (a stale choice from an older list is dropped,
 * never sent).
 */
export function chosenDeleteId(choice: string | null | undefined, deletable: readonly DeletableWorkspace[] | null | undefined): string | null {
  return choice && (deletable ?? []).some((w) => w.id === choice) ? choice : null;
}

/** What the person is told after an accept. There is no workspace switch: their other workspaces stay. */
export function joinedNotice(result: { workspaceName: string; deletedWorkspace?: DeletableWorkspace | null }): { joined: string; deleted: string | null } {
  return { joined: result.workspaceName, deleted: result.deletedWorkspace?.name ?? null };
}

/**
 * The cache key of the signed-in person's own invitations. It carries the account id, so one account's list is
 * never shown to the next one signed in on the same tab.
 */
export function myInvitationsKey(userId: string | null | undefined): readonly unknown[] {
  return ["nexus", "my-workspace-invitations", userId ?? null];
}

/** The invitations to show: none while the last load failed, never the list from before the failure. */
export function visibleInvitations<T>(data: { invitations?: T[] } | null | undefined, isError: boolean): T[] {
  return isError ? [] : data?.invitations ?? [];
}

/** POST /api/workspaces/members, POST /api/admin/users/[id]/workspace-memberships: invited (pending) or joined. */
export function isPendingInvite(r: { status?: string | null } | null | undefined): boolean {
  return r?.status === "pending";
}

/** POST /api/teams add-member: the people who were only invited to the workspace, not added to the team. */
export function invitedNames(r: { invited?: Array<{ name?: string | null; email: string }> | null } | null | undefined): string[] {
  return (r?.invited ?? []).map((u) => (u.name && u.name.trim()) || u.email);
}

/** 403 { code: "NOT_WORKSPACE_MEMBER" } from teams add-member: show the server's sentence. */
export function isNotWorkspaceMember(status: number, payload: unknown): boolean {
  return status === 403 && !!payload && typeof payload === "object" && (payload as { code?: unknown }).code === "NOT_WORKSPACE_MEMBER";
}
