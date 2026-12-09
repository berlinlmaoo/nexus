import { Link, useLocation } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { MailOpen } from "lucide-react";
import { nexusApi } from "@/lib/nexus-api";
import { MY_INVITATIONS_KEY } from "@/lib/workspace-invitations";
import { useLang } from "@/lib/lang";

/**
 * A slim line above every page while a workspace invitation waits for the signed-in person (owner, 9 Dec 2026).
 * Banner only: no badge, no new menu entry. Hidden on /invitations itself, where the invitations are.
 */
export function WorkspaceInvitesBanner() {
  const { t, tn } = useLang();
  const { pathname } = useLocation();
  const q = useQuery({ queryKey: MY_INVITATIONS_KEY, queryFn: nexusApi.myWorkspaceInvitations, retry: false, staleTime: 60_000, refetchOnWindowFocus: true });
  const list = q.data?.invitations ?? [];
  if (list.length === 0 || pathname.startsWith("/invitations")) return null;
  const text = list.length === 1
    ? t("You're invited to join {workspace}.", { workspace: list[0].workspaceName })
    : tn(list.length, "{n} workspace invitation is waiting for you.", "{n} workspace invitations are waiting for you.");
  // Phone: above the page header's pinned bar (z-40), whose colour band reaches 6rem above it and would hide this
  // line. The bar only pins once this line has scrolled out, so the two never overlap.
  return (
    <div role="status" className="relative z-[41] mx-4 mt-3 flex items-center gap-3 rounded-xl border border-ring/30 bg-ring/[0.08] px-3 py-2 md:mx-8 md:mt-4">
      <MailOpen className="h-4 w-4 shrink-0 text-accent-foreground" aria-hidden />
      <span className="min-w-0 flex-1 text-sm">{text}</span>
      <Link to="/invitations" search={list.length === 1 ? { id: list[0].id } : {}} className="inline-flex h-8 shrink-0 items-center rounded-md bg-primary px-3 text-sm font-semibold text-primary-foreground shadow-soft transition hover:bg-primary/90 pointer-coarse:min-h-[44px]">
        {t("View")}
      </Link>
    </div>
  );
}
