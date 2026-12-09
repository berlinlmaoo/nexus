/**
 * Workspace invitations (owner, 9 Dec 2026), the pure part: request paths and bodies, and how a server answer is
 * read. No React, no fetch, so invitation-outcome.test.mjs runs it with plain node, and the iOS port
 * (APIClient.swift / InvitationsView.swift) follows the same cases.
 */

/** Why an accept, decline or cancel was refused. The server contract branches on the HTTP status; only a 409 says more. */
export type InvitationRefusal = "gone" | "expired" | "changed" | "accepted" | "declined" | "cancelled" | "invalid" | "version-required";

export function invitationRefusal(status: number, payload: unknown): InvitationRefusal | null {
  const p = (payload && typeof payload === "object" ? payload : {}) as { status?: unknown; code?: unknown };
  if (status === 404) return "gone";
  if (status === 410) return "expired";
  if (status === 400 && p.code === "VERSION_REQUIRED") return "version-required";
  if (status !== 409) return null;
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

/** Accept body: the version the person was shown, and their own absorb choice (only offered with a personal workspace). */
export function acceptBody(version: number, absorbOffered: boolean, absorbChecked: boolean): { version: number; absorbPersonalWorkspace: boolean } {
  return { version, absorbPersonalWorkspace: absorbOffered && absorbChecked };
}

/**
 * After an accept: the server does not switch the active workspace. Unless the person left their personal
 * workspace and nothing was kept, the old workspace stays the main one and they are told so.
 */
export function oldWorkspaceStaysMain(absorbAsked: boolean, kept: readonly string[] | null | undefined): boolean {
  return !absorbAsked || (kept?.length ?? 0) > 0;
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
