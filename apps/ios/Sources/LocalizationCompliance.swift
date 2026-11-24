import Foundation

// ─────────────────────────────────────────────────────────────────────────────
// Indonesian for the App Store compliance pass (owner, 24 Nov 2026): Privacy Policy and Terms of Service links
// (LegalLinks.swift: Login, Sign-up, Settings) and the sign-up consent checkbox. Same words as the web
// (apps/web/src/lib/i18n/id-compliance.ts). Keys must not appear in any other Localization*.swift
// (scripts/check-localization.sh).
// ─────────────────────────────────────────────────────────────────────────────

extension AppLanguage {
    static let indonesianCompliance: [String: String] = [
        "Privacy Policy": "Kebijakan Privasi",
        "Terms of Service": "Syarat & Ketentuan",
        "I agree to the %@ and %@": "Saya setuju dengan %@ dan %@",
        "I agree to the Terms of Service and Privacy Policy": "Saya setuju dengan Syarat & Ketentuan dan Kebijakan Privasi",
        "Tick the box to agree to the Terms of Service and Privacy Policy first.": "Centang dulu persetujuan Syarat & Ketentuan dan Kebijakan Privasi.",
        "Checked": "Dicentang",
        "Not checked": "Belum dicentang",
    ]
}
