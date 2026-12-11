import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useReducer,
  useState,
  type ComponentType,
} from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { useQuery } from "@tanstack/react-query";
import {
  Building2,
  CalendarPlus,
  ChartColumn,
  Check,
  Clock,
  Hand,
  Laptop,
  ListChecks,
  LocateFixed,
  Lock,
  MailCheck,
  MapPin,
  Paperclip,
  Pointer,
  Route,
  ScrollText,
  UserPlus,
  WifiOff,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogOverlay, DialogPortal, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/EmptyState";
import { nexusApi } from "@/lib/nexus-api";
import { useLang } from "@/lib/lang";
import { useWebAppConfig } from "@/lib/meetings";
import { useModalTurn } from "@/lib/modal-queue";
import { cn } from "@/lib/utils";
import {
  OPEN_WHATS_NEW_EVENT,
  WHATS_NEW_VERSION,
  markWhatsNewSeen,
  whatsNewQueueState,
  whatsNewEntries,
  type WhatsNewEntry,
  type WhatsNewIcon,
} from "@/lib/whats-new";

/** The menu entry's glyph: a page of notes, because that is what opens (release notes), and not a sparkle
 *  (DESIGN.md keeps sparkles for GIDEON). */
export const WhatsNewIconGlyph = ScrollText;

/** Same meaning as the SF Symbols on iOS, from the icon set the rest of the web app uses. */
const ICONS: Record<
  WhatsNewIcon,
  ComponentType<{ className?: string; "aria-hidden"?: boolean }>
> = {
  hand: Pointer,
  clock: Clock,
  wifiOff: WifiOff,
  chart: ChartColumn,
  userPlus: UserPlus,
  mapPin: Route,
  permit: Hand,
  checklist: ListChecks,
  building: MapPin,
  laptop: Laptop,
  paperclip: Paperclip,
  calendar: CalendarPlus,
  location: LocateFixed,
  office: Building2,
  lock: Lock,
  mail: MailCheck,
  check: Check,
};

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * Mounted once in the signed-in shell (routes/_app.tsx). Shows the notes by itself once per version for each person
 * in this browser (iOS WhatsNewGate, Android WhatsNew.due/seen), in its place in the start-up modal queue, and
 * whenever the menu entry asks. Closing it, either way, marks this version seen.
 */
export function WhatsNewHost() {
  const profile = useQuery({
    queryKey: ["nexus", "profile"],
    queryFn: nexusApi.profile,
    retry: false,
    staleTime: 60_000,
  });
  const user = profile.data?.user;
  const userId = user?.id ?? "";
  const [asked, setAsked] = useState(false);
  // Bumped when the dialog closes, so the state below is read again once "seen" is recorded (in memory, and in
  // storage when it takes the write).
  const [closes, bumpCloses] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    const onOpen = () => setAsked(true);
    window.addEventListener(OPEN_WHATS_NEW_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_WHATS_NEW_EVENT, onOpen);
  }, []);

  // Derived in this render from the profile it has, never set later in an effect: an effect leaves one render in
  // which the queue hears "idle" from a loaded profile, and the App Store promo takes the turn and keeps it.
  const state = useMemo(
    () => whatsNewQueueState({ profilePending: profile.isPending, user, storage: storage() }),
    // `closes` re-reads the seen state after a close.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [profile.isPending, user?.id, user?.onboardedAt, user?.avatar, closes],
  );
  const due = state === "want";
  const turn = useModalTurn("whatsNew", state);

  const close = useCallback(() => {
    if (userId) markWhatsNewSeen(storage(), userId);
    bumpCloses();
    setAsked(false);
  }, [userId]);

  return <WhatsNewDialog open={asked || (due && turn)} onClose={close} />;
}

export function WhatsNewDialog({
  open,
  onClose,
  version = WHATS_NEW_VERSION,
}: {
  open: boolean;
  onClose: () => void;
  version?: string;
}) {
  const { t, lang } = useLang();
  const config = useWebAppConfig();
  const outsideAutoCheckout = config.data?.flags?.outsideAutoCheckout === true;
  const entries = useMemo(
    () => whatsNewEntries(version, { outsideAutoCheckout }),
    [version, outsideAutoCheckout],
  );
  const headline = entries.filter((e) => e.kind === "headline");
  const also = entries.filter((e) => e.kind === "also");
  const fixes = entries.filter((e) => e.kind === "fix");
  const versionId = useId();

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      <DialogPortal>
        <DialogOverlay className="z-[70] bg-scrim" />
        <DialogPrimitive.Content
          lang={lang}
          aria-describedby={versionId}
          data-whats-new=""
          className="reduce-motion-fade fixed left-1/2 top-1/2 z-[70] flex max-h-[calc(100dvh_-_2rem)] w-[calc(100%_-_2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-3xl border border-border bg-card shadow-pop outline-none duration-200 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95"
        >
          <div className="flex items-start justify-between gap-3 px-5 pb-3 pt-5">
            <div className="min-w-0">
              <DialogTitle className="font-display text-xl font-bold leading-tight tracking-tight">
                {t("What's new")}
              </DialogTitle>
              <p id={versionId} className="mt-0.5 text-[13px] text-muted-foreground">
                {t("NEXUS {version}", { version })}
              </p>
            </div>
            <DialogPrimitive.Close
              aria-label={t("Close")}
              className="-mr-2 -mt-1 grid size-11 shrink-0 cursor-pointer place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground active:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="h-4 w-4" aria-hidden />
            </DialogPrimitive.Close>
          </div>

          <div
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5"
            aria-label={t("Release notes for NEXUS {version}", { version })}
            role="region"
            tabIndex={0}
          >
            {entries.length === 0 ? (
              <EmptyState
                compact
                icon={WhatsNewIconGlyph}
                title={t("Nothing new to show")}
                message={t("No release notes were written for this version.")}
              />
            ) : (
              <div className="space-y-6">
                {headline.length > 0 && (
                  <ul className="space-y-5">
                    {headline.map((e) => (
                      <HeadlineRow key={e.title} entry={e} />
                    ))}
                  </ul>
                )}
                {also.length > 0 && <ShortList heading={t("Also new")} rows={also} />}
                {fixes.length > 0 && <ShortList heading={t("Fixed")} rows={fixes} />}
              </div>
            )}
          </div>

          <div className="border-t border-border px-5 py-4">
            <Button onClick={onClose} className="h-11 w-full rounded-2xl text-sm font-semibold">
              {t("Got it")}
            </Button>
          </div>
        </DialogPrimitive.Content>
      </DialogPortal>
    </Dialog>
  );
}

/** Something you do differently tomorrow: the glyph in the violet wash, a title, and what changed. */
function HeadlineRow({ entry }: { entry: WhatsNewEntry }) {
  const { t } = useLang();
  const Icon = ICONS[entry.icon];
  return (
    <li className="flex gap-3">
      <span
        className="grid size-9 shrink-0 place-items-center rounded-xl bg-accent text-accent-foreground"
        aria-hidden
      >
        <Icon className="h-[18px] w-[18px]" aria-hidden />
      </span>
      <div className="min-w-0">
        <h3 className="text-[15px] font-semibold leading-snug text-foreground">{t(entry.title)}</h3>
        {entry.body && (
          <p className="mt-1 text-sm leading-relaxed text-muted-foreground text-pretty">
            {t(entry.body)}
          </p>
        )}
      </div>
    </li>
  );
}

/** "Also new" and "Fixed": one line each, grouped in one quiet hairline box under a sentence-case label. */
function ShortList({ heading, rows }: { heading: string; rows: WhatsNewEntry[] }) {
  const { t } = useLang();
  return (
    <section>
      <h3 className="mb-2 text-xs font-semibold text-muted-foreground">{heading}</h3>
      <ul className="space-y-2.5 rounded-2xl border border-border bg-background p-3.5">
        {rows.map((e) => {
          const Icon = ICONS[e.icon];
          return (
            <li key={e.title} className="flex gap-2.5 text-sm leading-snug text-foreground">
              <Icon
                className={cn(
                  "mt-0.5 h-4 w-4 shrink-0",
                  e.kind === "fix"
                    ? "text-emerald-600 dark:text-success"
                    : "text-accent-foreground",
                )}
                aria-hidden
              />
              <span className="min-w-0">{t(e.title)}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
