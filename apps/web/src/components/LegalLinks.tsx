import { useLang } from "@/lib/lang";

/**
 * Privacy Policy and Terms of Service inside the app (App Store 5.1.1, owner 24 Nov 2026). Both are public pages
 * served by the Next.js app (src/app/privacy, src/app/terms; nginx routes /privacy and /terms to it), opened in a
 * new tab so a half-filled form is not lost. Same three places as iOS: Login, Sign-up (the consent box), Settings.
 */
export const PRIVACY_PATH = "/privacy";
export const TERMS_PATH = "/terms";
/** The Terms version a sign-up agrees to; stored on the account at /api/auth/register/verify (User.termsVersion).
 * Same value as the server's TERMS_VERSION and iOS LegalDocs.termsVersion. */
export const TERMS_VERSION = "2026-11-24";

const linkCls = "font-semibold text-foreground underline underline-offset-2 decoration-foreground/30 hover:decoration-foreground";

/** "Privacy Policy · Terms of Service", small and centred. */
export function LegalLinks({ className = "" }: { className?: string }) {
  const { t } = useLang();
  return (
    <p className={`flex flex-wrap items-center justify-center gap-x-2 text-xs text-muted-foreground ${className}`}>
      <a href={PRIVACY_PATH} target="_blank" rel="noopener" className="hover:text-foreground hover:underline underline-offset-2">{t("Privacy Policy")}</a>
      <span aria-hidden>·</span>
      <a href={TERMS_PATH} target="_blank" rel="noopener" className="hover:text-foreground hover:underline underline-offset-2">{t("Terms of Service")}</a>
    </p>
  );
}

/** Sign-up's consent checkbox. The two document names are links; clicking them never ticks the box. */
export function TermsConsent({ checked, onChange, disabled }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const { t } = useLang();
  const terms = t("Terms of Service");
  const privacy = t("Privacy Policy");
  // One sentence per language with two slots, so the word order stays the translator's.
  const [before, middle, after] = t("I agree to the {terms} and {privacy}", { terms: "\u0000", privacy: "\u0000" }).split("\u0000");
  return (
    <div className="flex items-start gap-3 px-1">
      <input
        id="terms-consent"
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        aria-label={t("I agree to the Terms of Service and Privacy Policy")}
        className="mt-0.5 h-5 w-5 shrink-0 cursor-pointer rounded border-border accent-primary disabled:opacity-50"
      />
      <label htmlFor="terms-consent" className="text-sm leading-snug text-muted-foreground">
        {before}
        <a href={TERMS_PATH} target="_blank" rel="noopener" className={linkCls}>{terms}</a>
        {middle}
        <a href={PRIVACY_PATH} target="_blank" rel="noopener" className={linkCls}>{privacy}</a>
        {after}
      </label>
    </div>
  );
}
