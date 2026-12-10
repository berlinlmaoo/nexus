import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Check, Loader2, MailOpen, X } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/PageHeader";
import { PageBody } from "@/components/PageLayout";
import { EmptyState, EmptyAction } from "@/components/EmptyState";
import { LoadError } from "@/components/LoadError";
import { AvatarFace } from "@/components/Avatar";
import { ApiError, fmtDate, nexusApi, ORG_ROLE_LABEL, type NexusMyWorkspaceInvitation } from "@/lib/nexus-api";
import { invitationErrorText, MY_INVITATIONS_KEY, useMyInvitations } from "@/lib/workspace-invitations";
import { acceptBody, chosenDeleteId, deleteChoiceKind, initialDeleteChoice, invitationRefusal, joinedNotice, keepsInvitation } from "@/lib/invitation-outcome";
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
  const { query: q, invitations: list } = useMyInvitations();

  return (
    <div>
      <PageHeader title={t("Workspace invitations")} subtitle={t("Workspaces that invited you. You join only when you accept.")} />
      <PageBody className="max-w-3xl">
        {(q.isLoading || q.isPending && q.fetchStatus === "idle") && <div role="status" className="grid place-items-center py-12 text-muted-foreground"><Loader2 className="h-6 w-6 animate-spin" aria-hidden /><span className="sr-only">{t("Loading invitations…")}</span></div>}
        {q.isError && <LoadError error={q.error} what={t("your invitations")} onRetry={() => void q.refetch()} />}
        {q.isSuccess && list.length === 0 && (
          <EmptyState icon={MailOpen} tone="muted" title={t("No pending invitations")}
            message={focusId ? t("This invitation was already answered, cancelled or has expired.") : t("When a workspace invites you, it shows up here.")}
            action={<EmptyAction to="/dashboard" secondary>{t("Go to the dashboard")}</EmptyAction>} />
        )}
        {list.length > 0 && (
          <div className="space-y-3">
            {list.map((inv) => <InvitationCard key={`${inv.id}:${inv.version}`} inv={inv} focused={inv.id === focusId} />)}
          </div>
        )}
      </PageBody>
    </div>
  );
}

function InvitationCard({ inv, focused }: { inv: NexusMyWorkspaceInvitation; focused: boolean }) {
  const { t } = useLang();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const ref = useRef<HTMLDivElement>(null);
  const deletable = inv.deletableWorkspaces ?? [];
  const kind = deleteChoiceKind(deletable);
  // The one workspace the person agreed to delete, or null. Pre-ticked only for a suggested single workspace.
  const [deleteId, setDeleteId] = useState<string | null>(() => initialDeleteChoice(inv));
  const [confirmDecline, setConfirmDecline] = useState(false);

  useEffect(() => { if (focused) ref.current?.scrollIntoView({ block: "center" }); }, [focused]);

  const refresh = () => qc.invalidateQueries({ queryKey: MY_INVITATIONS_KEY });
  const accept = useMutation({
    mutationFn: () => nexusApi.acceptWorkspaceInvitation(inv.id, acceptBody(inv.version, chosenDeleteId(deleteId, deletable))),
    onSuccess: (result) => {
      // No workspace switch exists: data comes from every membership. Everything workspace-scoped is refetched,
      // and the person lands on the dashboard with the new workspace in it.
      const notice = joinedNotice(result);
      void qc.invalidateQueries();
      toast.success(t("You joined {workspace}.", { workspace: notice.joined }),
        notice.deleted ? { description: t("{name} was deleted.", { name: notice.deleted }) } : undefined);
      void navigate({ to: "/dashboard" });
    },
    onError: (e) => {
      toast.error(t("Couldn't accept the invitation"), { description: invitationErrorText(e) });
      // A workspace that can't be deleted changed nothing: the invitation stays as it is, so the person can accept
      // without deleting. Any other refusal reloads the list (a changed invitation shows its new details first).
      if (e instanceof ApiError && keepsInvitation(invitationRefusal(e.status, e.payload))) { setDeleteId(null); return; }
      void refresh();
    },
  });
  const decline = useMutation({
    mutationFn: () => nexusApi.declineWorkspaceInvitation(inv.id, inv.version),
    onSuccess: () => { toast.success(t("Invitation to {workspace} declined", { workspace: inv.workspaceName })); void refresh(); },
    onError: (e) => { setConfirmDecline(false); toast.error(t("Couldn't decline the invitation"), { description: invitationErrorText(e) }); void refresh(); },
  });
  const busy = accept.isPending || decline.isPending;
  const inviter = inv.inviter.name || t("Someone");

  return (
    <div ref={ref} className={cn("rounded-3xl border bg-card p-5", focused ? "border-ring/60 shadow-soft ring-2 ring-ring/25" : "border-border")}>
      <div className="flex items-start gap-3">
        <AvatarFace name={inviter} avatar={inv.inviter.avatar} size={40} decorative />
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold break-words">{inv.workspaceName}</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">{t("{name} invited you as {role}.", { name: inviter, role: ORG_ROLE_LABEL[inv.role] ?? inv.role })}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">{t("Expires {date}", { date: fmtDate(inv.expiresAt) })}</p>
        </div>
      </div>

      {kind === "one" && (
        <label className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-lg border border-border bg-background px-3 py-2.5">
          <input type="checkbox" checked={deleteId === deletable[0].id} onChange={(e) => setDeleteId(e.target.checked ? deletable[0].id : null)} disabled={busy} className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-ring disabled:cursor-not-allowed" />
          <span className="min-w-0">
            <span className="block text-sm font-medium break-words">{t("Also delete my empty workspace “{name}”", { name: deletable[0].name })}</span>
            <span className="block text-xs text-muted-foreground">{t("Only this workspace, and only if nothing is in it. Your other workspaces stay.")}</span>
          </span>
        </label>
      )}
      {kind === "many" && (
        <fieldset className="mt-4 rounded-lg border border-border bg-background px-3 py-2.5" disabled={busy}>
          <legend className="sr-only">{t("Also delete one of my empty workspaces")}</legend>
          <p aria-hidden className="text-sm font-medium">{t("Also delete one of my empty workspaces")}</p>
          <p className="text-xs text-muted-foreground">{t("Pick one, or keep them all. Only that workspace is deleted, and only if nothing is in it.")}</p>
          <div className="mt-2 space-y-1">
            {[{ id: null as string | null, label: t("Keep all my workspaces") }, ...deletable.map((w) => ({ id: w.id as string | null, label: t("Delete “{name}”", { name: w.name }) }))].map((o) => (
              <label key={o.id ?? "none"} className="flex cursor-pointer items-center gap-2.5 rounded-md py-1 text-sm pointer-coarse:min-h-[44px]">
                <input type="radio" name={`delete-${inv.id}`} checked={deleteId === o.id} onChange={() => setDeleteId(o.id)} className="h-4 w-4 shrink-0 cursor-pointer accent-ring disabled:cursor-not-allowed" />
                <span className="min-w-0 break-words">{o.label}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}

      {confirmDecline ? (
            <div className="mt-4 space-y-2 rounded-lg border border-destructive/30 bg-destructive/[0.04] px-3 py-2.5">
              <p className="text-sm font-semibold">{t("Decline the invitation to {workspace}?", { workspace: inv.workspaceName })}</p>
              <p className="text-xs text-muted-foreground">{t("You won't join. They can invite you again later.")}</p>
              <div className="flex flex-wrap justify-end gap-2">
                <button type="button" onClick={() => setConfirmDecline(false)} disabled={busy} className="cursor-pointer rounded-md border border-border px-3 py-1.5 text-sm font-semibold transition hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-[44px]">{t("Cancel")}</button>
                <button type="button" onClick={() => decline.mutate()} disabled={busy} autoFocus className="inline-flex cursor-pointer items-center gap-2 rounded-md bg-destructive px-3 py-1.5 text-sm font-semibold text-destructive-foreground shadow-soft transition hover:bg-destructive/90 disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-[44px]">{decline.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} {t("Decline")}</button>
              </div>
            </div>
          ) : (
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button type="button" onClick={() => setConfirmDecline(true)} disabled={busy} className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md border border-border px-4 py-1.5 text-sm font-semibold transition hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50 max-sm:flex-1 pointer-coarse:min-h-[44px]"><X className="h-4 w-4" aria-hidden /> {t("Decline")}</button>
              <button type="button" onClick={() => accept.mutate()} disabled={busy} className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md bg-primary px-4 py-1.5 text-sm font-semibold text-primary-foreground shadow-soft transition hover:bg-primary/90 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 max-sm:flex-1 pointer-coarse:min-h-[44px]">{accept.isPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Check className="h-4 w-4" aria-hidden />} {t("Accept")}</button>
            </div>
      )}
    </div>
  );
}
