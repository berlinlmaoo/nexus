// Workspace invitations (owner, 9 Dec 2026): an existing account is no longer added to a workspace on the spot. It
// gets a pending invitation and joins only after accepting it on /invitations. These helpers keep the wording the
// same everywhere an invitation can come back from the server (Settings, Control Room, Teams). The pure rules are
// in invitation-outcome.ts.
import { toast } from "sonner";
import { ApiError, type NexusTeamAddMemberResult } from "@/lib/nexus-api";
import { failureText } from "@/lib/failure";
import { invitationRefusal, invitedNames, isNotWorkspaceMember } from "@/lib/invitation-outcome";
import { t } from "@/lib/lang";

export const MY_INVITATIONS_KEY = ["nexus", "my-workspace-invitations"] as const;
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
