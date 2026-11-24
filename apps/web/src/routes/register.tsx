import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { ArrowLeft, ArrowRight, Loader2, MailCheck } from "lucide-react";
import nexusLogo from "@/assets/nexus-logo.png";
import { celebrate } from "@/components/Celebration";
import { ApiError, nexusApi } from "@/lib/nexus-api";
import { useLang } from "@/lib/lang";
import { TermsConsent, TERMS_VERSION } from "@/components/LegalLinks";

// `?code=` prefills the workspace code, so a company can hand out one link instead of a code
// people have to retype: /register?code=A1B2C3D4E5F6.
export const Route = createFileRoute("/register")({
  component: RegisterPage,
  validateSearch: (s: Record<string, unknown>): { code?: string } =>
    typeof s.code === "string" && s.code.trim() ? { code: s.code.trim() } : {},
});

function errMsg(err: unknown, fallback: string) {
  if (err instanceof ApiError) {
    const p = err.payload as { error?: string } | null;
    return p?.error ?? err.message ?? fallback;
  }
  return fallback;
}

function RegisterPage() {
  const navigate = useNavigate();
  const { t } = useLang();
  const search = Route.useSearch();
  const [step, setStep] = useState<"form" | "otp">("form");
  // Sent at both steps. The server only acts on it at /verify, but checks it at /register so a
  // typo is caught before the email goes out. Without it, every signup landed in a personal
  // workspace and somebody had to move each person into the company by hand.
  const [workspaceCode, setWorkspaceCode] = useState(search.code ?? "");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  // "I agree to the Terms of Service and Privacy Policy" (App Store 5.1.1, owner 24 Nov 2026): Continue stays off
  // until it is ticked; the agreement is recorded on the account at /verify.
  const [agreed, setAgreed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const input =
    "w-full bg-white/60 dark:bg-card/90 border border-white/80 dark:border-border rounded-2xl px-5 py-4 text-foreground placeholder-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-ring/50 transition-all shadow-sm disabled:opacity-50";
  const labelCls = "text-xs font-bold uppercase tracking-wider text-muted-foreground ml-1 block";

  const submitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!name.trim() || !email.trim() || password.length < 8) {
      setError(t("Fill in your name, email, and a password of at least 8 characters."));
      return;
    }
    if (!agreed) {
      setError(t("Tick the box to agree to the Terms of Service and Privacy Policy first."));
      return;
    }
    setLoading(true);
    try {
      await nexusApi.register({ name: name.trim(), email: email.trim(), password, workspaceCode: workspaceCode.trim() || undefined });
      setInfo(t("Verification code sent to {email}. Check your inbox (or spam folder).", { email: email.trim() }));
      setStep("otp");
    } catch (err) {
      setError(errMsg(err, t("Couldn't sign you up. Try again.")));
    } finally {
      setLoading(false);
    }
  };

  const submitOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!code.trim()) {
      setError(t("Enter the verification code from your email."));
      return;
    }
    setLoading(true);
    try {
      await nexusApi.verifyRegister({ email: email.trim(), code: code.trim(), workspaceCode: workspaceCode.trim() || undefined, ...(agreed ? { termsAccepted: true, termsVersion: TERMS_VERSION } : {}) });
      const res = await nexusApi.login(email.trim(), password, "/dashboard").catch(() => ({ ok: false } as { ok: boolean }));
      celebrate(t("Account created. Welcome to NEXUS!"));
      setTimeout(() => navigate({ to: res.ok ? "/dashboard" : "/login" }), 300);
    } catch (err) {
      setError(errMsg(err, t("Wrong or expired code.")));
    } finally {
      setLoading(false);
    }
  };

  const resend = async () => {
    setError(null);
    setInfo(null);
    try {
      await nexusApi.resendRegisterOtp(email.trim());
      setInfo(t("A new code is on its way to your email."));
    } catch (err) {
      setError(errMsg(err, t("Couldn't resend the code.")));
    }
  };

  return (
    <div className="relative flex min-h-screen w-full items-center justify-center overflow-hidden bg-[#fdfcfb] dark:bg-background p-6" style={{ fontFamily: "Plus Jakarta Sans, sans-serif" }}>
      <div className="absolute left-[-10%] top-[-10%] h-[50%] w-[50%] animate-pulse rounded-full bg-primary/20 blur-[120px]" />
      <div className="absolute bottom-[-10%] right-[-10%] h-[50%] w-[50%] animate-pulse rounded-full bg-orange-200/40 blur-[120px]" style={{ animationDelay: "1s" }} />

      <div className="relative w-full max-w-md rounded-[2.5rem] border border-white/60 dark:border-border bg-white/40 dark:bg-card/80 p-10 shadow-[0_32px_64px_-16px_rgba(0,0,0,0.1)] backdrop-blur-2xl md:p-12">
        <div className="mb-6 flex justify-center">
          <img src={nexusLogo} alt="NEXUS" className="block h-20 w-20 object-contain drop-shadow-[0_12px_24px_rgba(79,70,229,0.35)]" />
        </div>
        <div className="mb-8 text-center">
          <h1 className="text-2xl font-bold uppercase tracking-[0.2em] text-foreground">{t("Request access")}</h1>
          <p className="mt-2 text-sm text-muted-foreground">{step === "form" ? t("Create a new NEXUS account.") : t("Enter the verification code from your email.")}</p>
        </div>

        {step === "form" ? (
          <form className="space-y-5" onSubmit={submitForm}>
            <div className="space-y-1.5">
              <label className={labelCls}>{t("Full name")}</label>
              <input type="text" required disabled={loading} value={name} onChange={(e) => setName(e.target.value)} placeholder={t("Your name")} className={input} />
            </div>
            <div className="space-y-1.5">
              <label className={labelCls}>{t("Email")}</label>
              <input type="email" required disabled={loading} value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t("you@email.com")} autoComplete="username" className={input} />
            </div>
            <div className="space-y-1.5">
              <label className={labelCls}>{t("Password")}</label>
              <input type="password" required disabled={loading} value={password} onChange={(e) => setPassword(e.target.value)} placeholder={t("At least 8 characters")} autoComplete="new-password" className={input} />
            </div>
            <div className="space-y-1.5">
              <label className={labelCls}>{t("Workspace code")}</label>
              <input type="text" disabled={loading} value={workspaceCode} onChange={(e) => setWorkspaceCode(e.target.value.toUpperCase())} placeholder={t("e.g. A1B2C3D4E5F6")} autoCapitalize="characters" autoCorrect="off" spellCheck={false} className={`${input} font-mono tracking-wider`} />
              <p className="ml-1 text-xs text-muted-foreground">{t("From your company, to join its workspace. Leave empty to start your own.")}</p>
            </div>

            <TermsConsent checked={agreed} onChange={setAgreed} disabled={loading} />

            {error && (
              <div className="rounded-2xl border border-red-100 bg-red-50 px-4 py-3 text-sm font-semibold text-red-600">
                {error}
                {/* The "already has an account" answer usually means an invite: the account exists
                    and only needs a password, so the way out is one tap away rather than a sentence. */}
                {error.includes("Forgot password") && (
                  <a href={`/forgot-password?email=${encodeURIComponent(email.trim())}&invited=1`} className="mt-2 block font-bold text-primary underline-offset-4 hover:underline">{t("Set your password →")}</a>
                )}
              </div>
            )}

            <button type="submit" disabled={loading || !agreed} className="group flex w-full items-center justify-center gap-2 rounded-2xl bg-primary py-4 font-bold text-primary-foreground shadow-xl shadow-primary/25 transition-all active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50">
              {loading ? <><Loader2 className="h-4 w-4 animate-spin" /> {t("Sending code…")}</> : <>{t("Continue")} <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-1" /></>}
            </button>
          </form>
        ) : (
          <form className="space-y-5" onSubmit={submitOtp}>
            {info && <div className="flex items-start gap-2 rounded-2xl border border-emerald-100 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-700"><MailCheck className="mt-0.5 h-4 w-4 shrink-0" /> {info}</div>}
            <div className="space-y-1.5">
              <label className={labelCls}>{t("Verification code")}</label>
              <input type="text" inputMode="numeric" required disabled={loading} value={code} onChange={(e) => setCode(e.target.value)} placeholder={t("6 digits")} className={`${input} text-center text-lg tracking-[0.5em]`} />
            </div>

            {error && <div className="rounded-2xl border border-red-100 bg-red-50 px-4 py-3 text-sm font-semibold text-red-600">{error}</div>}

            <button type="submit" disabled={loading} className="group flex w-full items-center justify-center gap-2 rounded-2xl bg-primary py-4 font-bold text-primary-foreground shadow-xl shadow-primary/25 transition-all active:scale-[0.98] disabled:opacity-70">
              {loading ? <><Loader2 className="h-4 w-4 animate-spin" /> {t("Verifying…")}</> : <>{t("Verify & sign in")} <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-1" /></>}
            </button>
            <div className="flex items-center justify-between text-xs">
              <button type="button" onClick={() => { setStep("form"); setError(null); }} className="inline-flex items-center gap-1 font-semibold text-muted-foreground hover:text-foreground"><ArrowLeft className="h-3 w-3" /> {t("Edit details")}</button>
              <button type="button" onClick={resend} className="font-semibold text-primary hover:underline">{t("Resend code")}</button>
            </div>
          </form>
        )}

        <div className="mt-8 text-center">
          <p className="text-sm text-muted-foreground">{t("Already have an account?")} <a href="/login" className="ml-1 font-bold text-primary underline-offset-4 hover:underline">{t("Sign in")}</a></p>
        </div>
      </div>
    </div>
  );
}
