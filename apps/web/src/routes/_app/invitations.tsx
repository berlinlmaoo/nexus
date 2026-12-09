import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Check, Loader2, MailOpen, X } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/PageHeader";
import { PageBody } from "@/components/PageLayout";
import { EmptyState, EmptyAction } from "@/components/EmptyState";
import { LoadError } from "@/components/LoadError";
import { AvatarFace } from "@/components/Avatar";
import { fmtDate, nexusApi, ORG_ROLE_LABEL, type NexusAcceptInvitationResult, type NexusMyWorkspaceInvitation } from "@/lib/nexus-api";
import { invitationErrorText, MY_INVITATIONS_KEY } from "@/lib/workspace-invitations";
import { acceptBody, oldWorkspaceStaysMain } from "@/lib/invitation-outcome";
import { useLang } from "@/lib/lang";
import { cn } from "@/lib/utils";

/**
 * Workspace invitations waiting for the signed-in person (owner, 9 Dec 2026). An existing account is no longer
 * added to a workspace without consent: it gets an invitation, and joins only by accepting it here. The
 * `workspace_invite` notification links to `/invitations?id=<id>`.
 */
export const Route = createFileRoute("/_app/invitations")({
  component: InvitationsPage,
  validateSearch: (s: Record<string, unknown>): { id?: string } => ({
    id: typeof s.id === "string" && s.id ? s.id : undefined,
  }),
});

function InvitationsPage() {
  const { t } = useLang();
  const { id: focusId } = Route.useSearch();
  const q = useQuery({ queryKey: MY_INVITATIONS_KEY, queryFn: nexusApi.myWorkspaceInvitations, retry: false });
  // Only an account whose workspaces have nobody else in them has a personal workspace to leave.
  const join = useQuery({ queryKey: ["nexus", "workspace-join"], queryFn: nexusApi.workspaceJoinStatus, retry: false, staleTime: 60_000 });
  const personal = join.data?.personalWorkspace ?? null;
  const list = q.data?.invitations ?? [];

  return (
    <div>
      <PageHeader title={t("Workspace invitations")} subtitle={t("Workspaces that invited you. You join only when you accept.")} />
      <PageBody className="max-w-3xl">
        {q.isLoading && <div className="grid place-items-center py-12 text-muted-foreground"><Loader2 className="h-6 w-6 animate-spin" /></div>}
        {q.isError && <LoadError error={q.error} what={t("your invitations")} onRetry={() => void q.refetch()} />}
        {q.isSuccess && list.length === 0 && (
          <EmptyState icon={MailOpen} tone="muted" title={t("No pending invitations")}
            message={focusId ? t("This invitation was already answered, cancelled or has expired.") : t("When a workspace invites you, it shows up here.")}
            action={<EmptyAction to="/dashboard" secondary>{t("Go to the dashboard")}</EmptyAction>} />
        )}
        {list.length > 0 && (
          <div className="space-y-3">
            {list.map((inv) => <InvitationCard key={inv.id} inv={inv} focused={inv.id === focusId} personal={personal} />)}
          </div>
        )}
      </PageBody>
    </div>
  );
}

function InvitationCard({ inv, focused, personal }: { inv: NexusMyWorkspaceInvitation; focused: boolean; personal: { id: string; name: string } | null }) {
  const { t } = useLang();
  const qc = useQueryClient();
  const ref = useRef<HTMLDivElement>(null);
  const [absorb, setAbsorb] = useState(inv.suggestAbsorbPersonalWorkspace);
  const [confirmDecline, setConfirmDecline] = useState(false);
  const [joined, setJoined] = useState<{ result: NexusAcceptInvitationResult; absorbAsked: boolean } | null>(null);

  useEffect(() => { if (focused) ref.current?.scrollIntoView({ block: "center" }); }, [focused]);

  const refresh = () => qc.invalidateQueries({ queryKey: MY_INVITATIONS_KEY });
  const showAbsorb = personal != null;
  const accept = useMutation({
    mutationFn: () => nexusApi.acceptWorkspaceInvitation(inv.id, acceptBody(inv.version, showAbsorb, absorb)),
    onSuccess: (result) => {
      const absorbAsked = showAbsorb && absorb;
      // Everything workspace-scoped changes. The server does not switch the active workspace, so a full reload
      // starts fresh from whatever it now picks.
      const stays = oldWorkspaceStaysMain(absorbAsked, result.kept);
      setJoined({ result, absorbAsked });
      if (!stays) window.setTimeout(() => { window.location.href = "/dashboard"; }, 1200);
    },
    // Any refusal reloads the list: a changed invitation (INVITATION_CHANGED) shows its new role and expiry before
    // the person answers again; an answered, cancelled or expired one drops out.
    onError: (e) => { toast.error(t("Couldn't accept the invitation"), { description: invitationErrorText(e) }); void refresh(); },
  });
  const decline = useMutation({
    mutationFn: () => nexusApi.declineWorkspaceInvitation(inv.id, inv.version),
    onSuccess: () => { toast.success(t("Invitation to {workspace} declined", { workspace: inv.workspaceName })); void refresh(); },
    onError: (e) => { setConfirmDecline(false); toast.error(t("Couldn't decline the invitation"), { description: invitationErrorText(e) }); void refresh(); },
  });
  const busy = accept.isPending || decline.isPending;
  const inviter = inv.inviter.name || t("Someone");

  return (
    <div ref={ref} className={cn("rounded-xl border bg-card p-5 shadow-soft", focused ? "border-ring/60 ring-2 ring-ring/25" : "border-border")}>
      <div className="flex items-start gap-3">
        <AvatarFace name={inviter} avatar={inv.inviter.avatar} size={40} decorative />
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold break-words">{inv.workspaceName}</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">{t("{name} invited you as {role}.", { name: inviter, role: ORG_ROLE_LABEL[inv.role] ?? inv.role })}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">{t("Expires {date}", { date: fmtDate(inv.expiresAt) })}</p>
        </div>
      </div>

      {joined ? (
        <div role="status" className="mt-4 space-y-3">
          <p className="flex items-center gap-2 text-sm font-semibold text-success"><Check className="h-4 w-4" aria-hidden /> {t("You joined {name}.", { name: joined.result.workspaceName })}</p>
          {oldWorkspaceStaysMain(joined.absorbAsked, joined.result.kept) ? (
            <>
              <p className="text-sm text-muted-foreground">
                {joined.result.kept.length > 0
                  ? t("Your other workspace ({names}) isn't empty, so it stays and is still your main workspace. You have joined {workspace} as well.", { names: joined.result.kept.join(", "), workspace: joined.result.workspaceName })
                  : t("Your old workspace stays your main workspace. You have joined {workspace} as well.", { workspace: joined.result.workspaceName })}
              </p>
              <div className="flex justify-end">
                <button type="button" onClick={() => { window.location.href = "/dashboard"; }} className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-1.5 text-sm font-semibold text-primary-foreground shadow-soft transition hover:bg-primary/90">{t("Go to the dashboard")}</button>
              </div>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">{t("Opening {workspace}…", { workspace: joined.result.workspaceName })}</p>
          )}
        </div>
      ) : (
        <>
          {showAbsorb && (
            <label className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-lg border border-border bg-background px-3 py-2.5">
              <input type="checkbox" checked={absorb} onChange={(e) => setAbsorb(e.target.checked)} disabled={busy} className="mt-0.5 h-4 w-4 shrink-0 accent-ring" />
              <span className="min-w-0">
                <span className="block text-sm font-medium">{t("Leave my empty personal workspace “{name}”", { name: personal!.name })}</span>
                <span className="block text-xs text-muted-foreground">{t("{workspace} becomes your main workspace. It is only removed if nothing is in it; otherwise it stays.", { workspace: inv.workspaceName })}</span>
              </span>
            </label>
          )}

          {confirmDecline ? (
            <div className="mt-4 space-y-2 rounded-lg border border-destructive/30 bg-destructive/[0.04] px-3 py-2.5">
              <p className="text-sm font-semibold">{t("Decline the invitation to {workspace}?", { workspace: inv.workspaceName })}</p>
              <p className="text-xs text-muted-foreground">{t("You won't join. They can invite you again later.")}</p>
              <div className="flex flex-wrap justify-end gap-2">
                <button type="button" onClick={() => setConfirmDecline(false)} disabled={busy} className="rounded-md border border-border px-3 py-1.5 text-sm font-semibold transition hover:bg-accent disabled:opacity-50">{t("Cancel")}</button>
                <button type="button" onClick={() => decline.mutate()} disabled={busy} autoFocus className="inline-flex items-center gap-2 rounded-md bg-destructive px-3 py-1.5 text-sm font-semibold text-destructive-foreground shadow-soft transition hover:bg-destructive/90 disabled:opacity-50">{decline.isPending && <Loader2 className="h-4 w-4 animate-spin" />} {t("Decline")}</button>
              </div>
            </div>
          ) : (
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button type="button" onClick={() => setConfirmDecline(true)} disabled={busy} className="inline-flex items-center justify-center gap-1.5 rounded-md border border-border px-4 py-1.5 text-sm font-semibold transition hover:bg-accent disabled:opacity-50 max-sm:flex-1 pointer-coarse:min-h-[44px]"><X className="h-4 w-4" /> {t("Decline")}</button>
              <button type="button" onClick={() => accept.mutate()} disabled={busy} className="inline-flex items-center justify-center gap-1.5 rounded-md bg-primary px-4 py-1.5 text-sm font-semibold text-primary-foreground shadow-soft transition hover:bg-primary/90 active:scale-[0.98] disabled:opacity-50 max-sm:flex-1 pointer-coarse:min-h-[44px]">{accept.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} {t("Accept")}</button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
