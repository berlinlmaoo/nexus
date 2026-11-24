import SwiftUI

// Privacy Policy and Terms of Service inside the app (App Store 5.1.1, owner 24 Nov 2026). Both are public
// pages of the production web (src/app/privacy, src/app/terms on the server), opened in the browser, so a
// reviewer reaches them signed out and on any server the build talks to. Shown on Login, on Sign-up (in the
// consent checkbox) and at the foot of Settings; the web has the same three places.

enum LegalDocs {
    static var privacyPolicyURL: URL { Config.productionBaseURL.appendingPathComponent("privacy") }
    static var termsURL: URL { Config.productionBaseURL.appendingPathComponent("terms") }
    /// The Terms version a sign-up agrees to. Sent with /api/auth/register/verify and stored on the account
    /// (User.termsAcceptedAt / termsVersion). Matches TERMS_VERSION on the server and the web.
    static let termsVersion = "2026-11-24"
}

/// "Privacy Policy · Terms of Service", small and centred: Login and Settings.
struct LegalLinksRow: View {
    var body: some View {
        HStack(spacing: 6) {
            Link(T("Privacy Policy"), destination: LegalDocs.privacyPolicyURL)
                .accessibilityIdentifier("legal.privacy")
            Text("·").accessibilityHidden(true)
            Link(T("Terms of Service"), destination: LegalDocs.termsURL)
                .accessibilityIdentifier("legal.terms")
        }
        .font(NXFont.text(12, .medium))
        .foregroundStyle(NX.mutedFg)
        .tint(NX.mutedFg)
        .frame(maxWidth: .infinity)
    }
}

/// Sign-up's consent: a box to tick, and a sentence whose two document names open the pages.
/// The box is its own button so a tap on a link never ticks it by accident.
struct TermsConsentRow: View {
    @Binding var agreed: Bool
    var disabled = false

    private var sentence: AttributedString {
        let terms = T("Terms of Service")
        let privacy = T("Privacy Policy")
        var text = AttributedString(String(format: T("I agree to the %@ and %@"), terms, privacy))
        for (name, url) in [(terms, LegalDocs.termsURL), (privacy, LegalDocs.privacyPolicyURL)] {
            if let range = text.range(of: name) {
                text[range].link = url
                text[range].font = NXFont.text(13, .semibold)
                text[range].underlineStyle = .single
            }
        }
        return text
    }

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Button { agreed.toggle() } label: {
                Image(systemName: agreed ? "checkmark.square.fill" : "square")
                    .font(.system(size: 20, weight: .regular))
                    .foregroundStyle(agreed ? NX.onyx : NX.mutedFg)
                    .frame(width: 28, height: 28)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(disabled)
            .accessibilityLabel(T("I agree to the Terms of Service and Privacy Policy"))
            .accessibilityValue(agreed ? T("Checked") : T("Not checked"))
            .accessibilityAddTraits(.isButton)
            .accessibilityIdentifier("signup.terms")

            Text(sentence)
                .font(NXFont.text(13))
                .foregroundStyle(NX.foreground)
                .tint(NX.onyx)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, 4)
        }
        .padding(.leading, 2)
    }
}
