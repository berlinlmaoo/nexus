/**
 * Terms of Service (src/app/terms/page.tsx) and the sign-up consent that records it (App Store 5.1.1, owner
 * 24 Nov 2026). Bump TERMS_VERSION when the Terms text changes materially; the clients send the version they
 * showed (web components/LegalLinks.tsx, iOS LegalLinks.swift) and it is stored on User.termsVersion.
 */
export const TERMS_VERSION = "2026-11-24"

/**
 * The consent in a sign-up body, or null. Optional by design: /api/auth/register/verify accepts bodies without it,
 * because released apps (iOS ≤ 0.1.6, Android) never send it and must keep signing people up.
 * A version string is kept only when it looks like one (a short date-like token), so the column holds no free text.
 */
export function termsConsentFrom(body: unknown): { at: Date; version: string } | null {
  if (!body || typeof body !== "object") return null
  const b = body as { termsAccepted?: unknown; termsVersion?: unknown }
  if (b.termsAccepted !== true) return null
  const v = typeof b.termsVersion === "string" && /^[0-9A-Za-z._-]{1,32}$/.test(b.termsVersion) ? b.termsVersion : TERMS_VERSION
  return { at: new Date(), version: v }
}
