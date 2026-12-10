import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, RotateCw, X } from "lucide-react";
import { toast } from "sonner";
import { AvatarFace } from "@/components/Avatar";
import { assignableRoles, fmtDate, nexusApi, ORG_ROLE_LABEL, ORG_ROLE_TONE, type NexusWorkspaceInvitation, type OrgRole } from "@/lib/nexus-api";
import { toastFailure } from "@/lib/failure";
import { invitationErrorText, WORKSPACE_INVITATIONS_KEY } from "@/lib/workspace-invitations";
import { useLang } from "@/lib/lang";
import { cn } from "@/lib/utils";

/**
 * Settings > Members: invitations that are still waiting for an answer (owner, 9 Dec 2026). One Above All / BoD
 * only, as the server rule. The invitee is not a member until they accept, so they are listed here and not in the
 * members list. No phone number: the server does not send one for a pending invitation.
 */
export function PendingInvitationsCard({ workspaceId, myRole }: { workspaceId?: string; myRole: string }) {
  const { t, tn } = useLang();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: [...WORKSPACE_INVITATIONS_KEY, workspaceId ?? ""], queryFn: () => nexusApi.workspaceInvitations(workspaceId), retry: false, enabled: !!workspaceId });
  const refresh = () => qc.invalidateQueries({ queryKey: WORKSPACE_INVITATIONS_KEY });
  const canAssign = new Set<string>(assignableRoles(myRole));

  const cancel = useMutation({
    mutationFn: (inv: NexusWorkspaceInvitation) => nexusApi.cancelWorkspaceInvitation(inv.id, inv.version),
    onSuccess: () => { toast.success(t("Invitation cancelled")); void refresh(); },
    onError: (e) => { toast.error(t("Couldn't cancel the invitation"), { description: invitationErrorText(e) }); void refresh(); },
  });
  const reinvite = useMutation({
    mutationFn: (inv: NexusWorkspaceInvitation) => nexusApi.inviteWorkspaceMember({ email: inv.invitee.email, role: inv.role as OrgRole, attendanceRole: inv.attendanceRole, workspaceId }),
    onSuccess: (r, inv) => {
      if (r.emailSent === false) toast.warning(t("Invitation renewed, but the email couldn't be sent"), { description: t("Ask {name} to open NEXUS to accept it.", { name: inv.invitee.name || inv.invitee.email }) });
      else toast.success(t("Invitation sent again to {email}", { email: inv.invitee.email }));
      void refresh();
    },
    onError: (e) => toastFailure(t("Couldn't send the invitation again"), e),
  });

  const list = q.data?.invitations ?? [];
  // Nothing waiting (or an older server without the endpoint): no card at all.
  if (!q.isSuccess || list.length === 0) return null;

  return (
    <div className="rounded-xl border border-border bg-card shadow-soft">
      <div className="border-b border-border p-4">
        <h2 className="font-semibold">{t("Pending invitations")}</h2>
        <p className="text-xs text-muted-foreground">{tn(list.length, "{n} person hasn't accepted yet. They join after accepting.", "{n} people haven't accepted yet. They join after accepting.")}</p>
      </div>
      <div className="divide-y divide-border">
        {list.map((inv) => {
          const name = inv.invitee.name || inv.invitee.email;
          const manageable = canAssign.has(inv.role);
          const rowBusy = (cancel.isPending && cancel.variables?.id === inv.id) || (reinvite.isPending && reinvite.variables?.id === inv.id);
          return (
            <div key={inv.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
              <AvatarFace name={name} avatar={inv.invitee.avatar} size={36} decorative />
              <div className="min-w-0 flex-1 max-sm:basis-[calc(100%-3rem)]">
                <div className="truncate text-sm font-semibold">{name}</div>
                <div className="truncate text-xs text-muted-foreground">{inv.invitee.email}</div>
                <div className="mt-0.5 text-xs text-muted-foreground">
                  {t("Invited by {name}", { name: inv.inviter.name || t("someone") })} · {inv.expired
                    ? <span className="font-semibold text-destructive">{t("Expired")}</span>
                    : t("expires {date}", { date: fmtDate(inv.expiresAt) })}
                </div>
              </div>
              <div className="flex items-center gap-2 max-sm:w-full max-sm:pl-12">
                <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-bold", ORG_ROLE_TONE[inv.role] ?? "bg-muted text-muted-foreground")}>{ORG_ROLE_LABEL[inv.role] ?? inv.role}</span>
                <span className="flex-1 sm:hidden" />
                {manageable && (
                  <>
                    <button type="button" disabled={rowBusy} onClick={() => reinvite.mutate(inv)} className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-border px-2.5 text-xs font-semibold transition hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-[44px]" title={t("Send the invitation again (new 14-day expiry)")}>
                      {reinvite.isPending && reinvite.variables?.id === inv.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <RotateCw className="h-3.5 w-3.5" aria-hidden />} {t("Re-invite")}
                    </button>
                    <button type="button" disabled={rowBusy} onClick={() => { if (confirm(t("Cancel the invitation to {name}?", { name }))) cancel.mutate(inv); }} className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold text-muted-foreground transition hover:bg-destructive/10 hover:text-destructive disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-[44px]">
                      {cancel.isPending && cancel.variables?.id === inv.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <X className="h-3.5 w-3.5" aria-hidden />} {t("Cancel")}
                    </button>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
