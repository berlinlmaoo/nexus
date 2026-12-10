// Workspace invitations (owner, 9 Dec 2026): an existing account is no longer added to a workspace on the spot. It
// gets a pending invitation and joins only after accepting it on /invitations. These helpers keep the wording the
// same everywhere an invitation can come back from the server (Settings, Control Room, Teams). The pure rules are
// in invitation-outcome.ts.
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { ApiError, nexusApi, type NexusTeamAddMemberResult } from "@/lib/nexus-api";
import { failureText } from "@/lib/failure";
import { invitationRefusal, invitedNames, isNotWorkspaceMember, myInvitationsKey, visibleInvitations } from "@/lib/invitation-outcome";
import { t } from "@/lib/lang";

/** Prefix of every account's invitation list, for invalidating whatever account is signed in. */
export const MY_INVITATIONS_KEY = ["nexus", "my-workspace-invitations"] as const;

/**
 * The signed-in person's own invitations, keyed by their account id (the profile the app shell already loads), so a
 * list fetched for one account is never shown to the next one. Nothing is fetched before the account is known, and
 * a failed load shows no list rather than the one from before.
 */
export function useMyInvitations(opts: { banner?: boolean } = {}) {
  const profile = useQuery({ queryKey: ["nexus", "profile"], queryFn: nexusApi.profile, staleTime: 60_000, refetchOnWindowFocus: false });
  const userId = profile.data?.user?.id ?? null;
  const q = useQuery({
    queryKey: myInvitationsKey(userId),
    queryFn: nexusApi.myWorkspaceInvitations,
    enabled: userId != null,
    retry: false,
    ...(opts.banner ? { staleTime: 60_000, refetchOnWindowFocus: true } : {}),
  });
  return { query: q, userId, invitations: visibleInvitations(q.data, q.isError) };
}
export const WORKSPACE_INVITATIONS_KEY = ["nexus", "workspace-invitations"] as const;

/** Why an accept, decline or cancel was refused. */
export function invitationErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    switch (invitationRefusal(e.status, e.payload)) {
      case "gone": return t("This invitation doesn't exist any more.");
      case "expired": return t("This invitation has expired. Ask for a new one.");
      case "changed": return t("This invitation was changed since you opened it. Check the new details and try again.");
      case "accepted": return t("This invitation was already accepted.");
      case "declined": return t("This invitation was already declined.");
      case "cancelled": return t("This invitation was cancelled.");
      case "invalid": return t("This invitation is no longer valid. Ask for a new one.");
      // The server's own sentence says why that workspace can't be deleted; nothing was accepted or deleted.
      case "delete-not-eligible":
      case "delete-id-invalid": {
        const msg = (e.payload as { error?: unknown } | null)?.error;
        return typeof msg === "string" && msg ? t(msg) : t("That workspace can't be deleted. Nothing changed; you can accept without deleting it.");
      }
      default: break;
    }
  }
  return failureText(e);
}

/** After a team add-member: say who was only invited (not in this workspace yet), never "added". */
export function toastTeamAddResult(r: NexusTeamAddMemberResult | null | undefined) {
  for (const name of invitedNames(r)) {
    toast.info(t("{name} is not in this workspace yet, so an invitation was sent. Add them to the team after they accept.", { name }));
  }
}

/** A refused team add-member. 403 NOT_WORKSPACE_MEMBER carries the server's own sentence. */
export function toastTeamAddError(e: unknown) {
  if (e instanceof ApiError && isNotWorkspaceMember(e.status, e.payload)) {
    toast.error(t("Couldn't add them to the team"), { description: t(e.message) });
    return;
  }
  toast.error(t("Couldn't add them to the team"), { description: failureText(e) });
}
