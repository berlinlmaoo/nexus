import SwiftUI
import UIKit
import UserNotifications

// MARK: - org role helpers (port of nexus-api assignableRoles / canEditTier)

let orgHierarchy: [String: Int] = ["ONE_ABOVE_ALL": 4, "BOD": 3, "MANAGER": 2, "STAFF": 1]
let orgRoles = ["ONE_ABOVE_ALL", "BOD", "MANAGER", "STAFF"]

func assignableRoles(_ viewer: String?) -> [String] {
    let t = orgHierarchy[viewer ?? ""] ?? 0
    if t < 3 { return [] }
    return orgRoles.filter { t == 4 || t > (orgHierarchy[$0] ?? 0) }
}
func canEditTier(_ viewer: String?, _ target: String?) -> Bool {
    let t = orgHierarchy[viewer ?? ""] ?? 0
    if t < 3 { return false }
    return t == 4 || (orgHierarchy[target ?? ""] ?? 0) < t
}
func orgRoleLabel(_ r: String?) -> String {
    switch (r ?? "").uppercased() {
    case "ONE_ABOVE_ALL": return "One Above All"; case "BOD": return "Board"
    case "MANAGER": return "Manager"; case "STAFF": return "Staff"; default: return r ?? "—"
    }
}

// MARK: - Workspace members (invite / change role / remove)

struct WorkspaceMembersCard: View {
    let workspaceId: String
    @State private var members: [WorkspaceRoster.Member] = []
    @State private var viewerRole: String?
    @State private var loading = true
    @State private var inviteEmail = ""
    @State private var inviteRole = "STAFF"
    @State private var busy = false
    @State private var err: String?
    /// What the last successful invite did, shown under the invite row. Separate from `err` so a
    /// later role change failing does not wipe the confirmation, and vice versa.
    @State private var inviteNotice: InviteNotice?
    @State private var openProfile: ProfileTarget?
    /// Invitations still waiting for an answer (owner, 9 Dec 2026): One Above All / BoD only, as the server rule.
    /// The invitee is not a member until they accept, so they are here and not in the members list.
    @State private var pending: [WorkspaceInvitationRow] = []
    @State private var cancelTarget: WorkspaceInvitationRow?
    @State private var pendingBusy: String?

    /// Two outcomes worth telling apart: the member is added either way, but only one of them
    /// means the person actually knows about it.
    private struct InviteNotice {
        let text: String
        let emailFailed: Bool
    }

    private var canInvite: Bool { !assignableRoles(viewerRole).isEmpty }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("MEMBERS").font(NXFont.text(11, .bold)).tracking(0.5).foregroundStyle(NX.violetText)
            if loading {
                ProgressView().tint(NX.violetText).frame(maxWidth: .infinity).padding(.vertical, 8)
            } else {
                if canInvite { inviteRow }
                if canInvite && !pending.isEmpty { pendingSection }
                ForEach(members) { m in memberRow(m) }
                if let err { Text(err).font(NXFont.text(12, .semibold)).foregroundStyle(NX.danger) }
            }
        }
        .nexusCard()
        .task { await load() }
        .navigationDestination(item: $openProfile) { MemberProfileView(target: $0) }
        .alert(T("Cancel the invitation to {name}?").replacingOccurrences(of: "{name}", with: cancelTarget?.inviteeName ?? ""),
               isPresented: Binding(get: { cancelTarget != nil }, set: { if !$0 { cancelTarget = nil } }), presenting: cancelTarget) { inv in
            Button(T("Keep it"), role: .cancel) {}
            Button(T("Cancel invitation"), role: .destructive) { Task { await cancelInvitation(inv) } }
        } message: { _ in
            Text(T("They won't be able to accept it any more. You can invite them again later."))
        }
    }

    private var pendingSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(T("Pending invitations")).font(NXFont.text(14, .semibold)).foregroundStyle(NX.foreground)
                .accessibilityAddTraits(.isHeader)
            Text(pending.count == 1
                 ? T("1 person hasn't accepted yet. They join after accepting.")
                 : T("%d people haven't accepted yet. They join after accepting.").replacingOccurrences(of: "%d", with: AppNumber.localInt(pending.count)))
                .font(NXFont.text(12)).foregroundStyle(NX.mutedFg).fixedSize(horizontal: false, vertical: true)
            ForEach(pending) { inv in pendingRow(inv) }
        }
        .padding(10).background(NX.muted.opacity(0.3), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .accessibilityIdentifier("members.pending-invitations")
    }

    private func pendingRow(_ inv: WorkspaceInvitationRow) -> some View {
        let manageable = assignableRoles(viewerRole).contains(inv.role)
        let busy = pendingBusy == inv.id
        return VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 10) {
                AvatarView(url: inv.invitee.avatar, initial: String(inv.inviteeName.prefix(1)).uppercased(), size: 36, userId: inv.invitee.id, name: inv.inviteeName)
                VStack(alignment: .leading, spacing: 1) {
                    Text(inv.inviteeName).font(NXFont.text(14, .semibold)).foregroundStyle(NX.foreground).lineLimit(1)
                    if let e = inv.invitee.email, e != inv.inviteeName { Text(e).font(NXFont.text(11)).foregroundStyle(NX.mutedFg).lineLimit(1) }
                    // "Invited by … · expires …" may take two lines rather than be cut.
                    (Text(T("Invited by {name}").replacingOccurrences(of: "{name}", with: inv.inviter.name ?? T("someone"))) + Text(" · ")
                        + (inv.expired == true
                            ? Text(T("Expired")).foregroundColor(NX.danger).fontWeight(.semibold)
                            : Text(invitationExpiryText(inv.expiresAt).map { T("expires {date}").replacingOccurrences(of: "{date}", with: $0) } ?? "")))
                        .font(NXFont.text(11)).foregroundStyle(NX.mutedFg).lineLimit(2).fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 6)
                // Read only: what they were invited as. The actions are the visible buttons below.
                RoleChip(role: inv.role)
            }
            if manageable {
                HStack(spacing: 8) {
                    Button { Task { await reinvite(inv) } } label: {
                        HStack(spacing: 5) {
                            if busy { ProgressView().scaleEffect(0.6) } else { Image(systemName: "arrow.clockwise") }
                            Text(T("Re-invite"))
                        }
                    }
                    .buttonStyle(NXButtonStyle(kind: .bordered, compact: true))
                    Button(role: .destructive) { cancelTarget = inv } label: {
                        Label(T("Cancel invitation"), systemImage: "xmark")
                    }
                    .buttonStyle(NXButtonStyle(kind: .ghost, compact: true))
                    .foregroundStyle(NX.danger)
                    Spacer(minLength: 0)
                }
                .padding(.leading, 46)
                .disabled(busy)
            }
        }
        .padding(.vertical, 4)
    }

    private func loadPending() async {
        guard !assignableRoles(viewerRole).isEmpty else { pending = []; return }
        // Quiet on failure: an older server without the route simply shows no section.
        pending = (try? await APIClient.shared.workspaceInvitations(workspaceId: workspaceId)) ?? pending
    }
    private func reinvite(_ inv: WorkspaceInvitationRow) async {
        guard let email = inv.invitee.email else { return }
        pendingBusy = inv.id; defer { pendingBusy = nil }
        err = nil; inviteNotice = nil
        do {
            let res = try await APIClient.shared.inviteWorkspaceMember(email: email, role: inv.role, workspaceId: workspaceId)
            inviteNotice = res.emailSent == false
                ? InviteNotice(text: String(format: T("The invitation to %@ is saved, but the email couldn't be sent. Ask them to open NEXUS to accept it."), email), emailFailed: true)
                : InviteNotice(text: String(format: T("Invitation sent again to %@"), email), emailFailed: false)
        } catch {
            err = (error as? LocalizedError)?.errorDescription ?? T("Couldn't send the invitation again")
        }
        await loadPending()
    }
    private func cancelInvitation(_ inv: WorkspaceInvitationRow) async {
        pendingBusy = inv.id; defer { pendingBusy = nil }
        err = nil
        do {
            try await APIClient.shared.cancelWorkspaceInvitation(id: inv.id, version: inv.version)
        } catch {
            err = (error as? LocalizedError)?.errorDescription ?? T("Couldn't cancel the invitation")
        }
        await loadPending()
    }

    private var inviteRow: some View {
        VStack(spacing: 8) {
            HStack(spacing: 8) {
                TextField(T("New member's email"), text: $inviteEmail).keyboardType(.emailAddress).autocorrectionDisabled().textInputAutocapitalization(.never)
                    .font(NXFont.text(14)).padding(10).background(NX.muted.opacity(0.5), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                Menu {
                    ForEach(assignableRoles(viewerRole), id: \.self) { r in Button(orgRoleLabel(r)) { inviteRole = r } }
                } label: {
                    Text(orgRoleLabel(inviteRole)).font(NXFont.text(12, .semibold)).foregroundStyle(NX.violetText)
                        .padding(.horizontal, 10).padding(.vertical, 8).background(NX.violet.opacity(0.12), in: Capsule())
                }
            }
            Button { Task { await invite() } } label: {
                HStack(spacing: 6) { if busy { ProgressView().scaleEffect(0.7).tint(.white) }; Text(T("Invite")) }
                    .font(NXFont.text(13, .bold)).foregroundStyle(NX.background)
                    .frame(maxWidth: .infinity).padding(.vertical, 9).background(NX.onyx, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }.buttonStyle(.plain).disabled(busy || !inviteEmail.contains("@"))
            if let inviteNotice {
                HStack(alignment: .top, spacing: 6) {
                    Image(systemName: inviteNotice.emailFailed ? "exclamationmark.triangle.fill" : "checkmark.circle.fill")
                        .font(.system(size: 12, weight: .semibold))
                    Text(inviteNotice.text).frame(maxWidth: .infinity, alignment: .leading)
                }
                .font(NXFont.text(12, .semibold))
                .foregroundStyle(inviteNotice.emailFailed ? NX.danger : NX.success)
            }
        }
        .padding(10).background(NX.muted.opacity(0.3), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    private func memberRow(_ m: WorkspaceRoster.Member) -> some View {
        HStack(spacing: 10) {
            // The role chip below is a Menu for anyone allowed to edit this person, so only the
            // name half becomes the button — a Menu inside a Button's label never gets the tap.
            Button {
                if let uid = m.userId {
                    openProfile = ProfileTarget(userId: uid, name: m.displayName, avatar: m.avatarURL)
                }
            } label: {
                HStack(spacing: 10) {
                    AvatarView(url: m.avatarURL, initial: m.initial, size: 36, userId: m.userId, name: m.displayName)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(m.displayName).font(NXFont.text(14, .semibold)).foregroundStyle(NX.foreground).lineLimit(1)
                        if let e = m.emailText, !e.isEmpty { Text(e).font(NXFont.text(11)).foregroundStyle(NX.mutedFg).lineLimit(1) }
                    }
                    Spacer(minLength: 6)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(m.userId == nil)
            if canEditTier(viewerRole, m.role) {
                Menu {
                    ForEach(assignableRoles(viewerRole), id: \.self) { r in
                        Button(orgRoleLabel(r)) { Task { await setRole(m, r) } }
                    }
                    Divider()
                    Button(role: .destructive) { Task { await remove(m) } } label: { Label(T("Remove"), systemImage: "person.badge.minus") }
                } label: { RoleChip(role: m.role ?? "STAFF") }
            } else {
                RoleChip(role: m.role ?? "STAFF")
            }
        }
        .padding(.vertical, 4)
    }

    private func load() async {
        if let r = try? await APIClient.shared.roster() { members = r.members ?? []; viewerRole = r.role }
        await loadPending()
        loading = false
    }
    private func invite() async {
        busy = true; err = nil; inviteNotice = nil; defer { busy = false }
        let typed = inviteEmail.trimmingCharacters(in: .whitespaces)
        do {
            let res = try await APIClient.shared.inviteWorkspaceMember(email: typed, role: inviteRole, workspaceId: workspaceId)
            // An existing account is only invited now and joins after accepting (owner, 9 Dec 2026).
            if WorkspaceInvitationRules.isPending(res.status) {
                let to = res.invitation?.invitee?.email ?? typed
                inviteNotice = res.emailSent == false
                    ? InviteNotice(text: String(format: T("The invitation to %@ is saved, but the email couldn't be sent. Ask them to open NEXUS to accept it."), to), emailFailed: true)
                    : InviteNotice(text: String(format: T("Invitation sent to %@, they join after accepting."), to), emailFailed: false)
                inviteEmail = ""
                await load()
                return
            }
            let who = res.member?.email ?? typed
            // `emailSent` is optional: a server from before it existed says nothing, and the
            // invite email already went out from those — so only an explicit false is a failure.
            if res.emailSent == false {
                inviteNotice = InviteNotice(text: String(format: T("Added %@, but the invite email couldn't be sent."), who),
                                            emailFailed: true)
            } else {
                inviteNotice = InviteNotice(text: String(format: T("Invite sent to %@ — they'll get an email to set their password."), who),
                                            emailFailed: false)
            }
            inviteEmail = ""
            await load()
        } catch {
            // The server's own sentence when it gave one ("User is already a workspace member",
            // a role above yours), rather than one generic line for every refusal.
            err = (error as? LocalizedError)?.errorDescription ?? T("Couldn't invite member.")
        }
    }
    private func setRole(_ m: WorkspaceRoster.Member, _ role: String) async {
        guard let id = m.id else { return }
        do { _ = try await APIClient.shared.updateWorkspaceMemberRole(memberId: id, role: role, workspaceId: workspaceId) }
        catch { err = (error as? LocalizedError)?.errorDescription ?? T("Couldn't change the role.") }
        await load()
    }
    private func remove(_ m: WorkspaceRoster.Member) async {
        guard let id = m.id else { return }
        do { _ = try await APIClient.shared.removeWorkspaceMember(memberId: id, workspaceId: workspaceId) }
        catch { err = (error as? LocalizedError)?.errorDescription ?? T("Couldn't remove the member.") }
        await load()
    }
}

// MARK: - Language

/// In-app language switch. Reads/writes the shared @Observable store, so picking a language
/// re-renders every screen immediately — no relaunch, unlike the system-locale mechanism.
struct LanguageCard: View {
    @State private var store = AppLanguage.shared

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(T("LANGUAGE")).font(NXFont.text(11, .bold)).tracking(0.5).foregroundStyle(NX.mutedFg)
            Text(T("Applies immediately across the whole app."))
                .font(NXFont.text(13)).foregroundStyle(NX.mutedFg)
            ForEach(AppLang.allCases) { l in
                Button {
                    store.lang = l
                    // The watch follows the phone's language; it only learns it from the context.
                    PhoneSessionBridge.shared.republish()
                } label: {
                    HStack(spacing: 10) {
                        Text(l.flag).font(.system(size: 20))
                        Text(l.label).font(NXFont.text(15, .semibold)).foregroundStyle(NX.foreground)
                        Spacer(minLength: 0)
                        Image(systemName: store.lang == l ? "checkmark.circle.fill" : "circle")
                            .font(.system(size: 18))
                            .foregroundStyle(store.lang == l ? NX.onyx : NX.mutedFg.opacity(0.4))
                    }
                    .padding(.vertical, 9).padding(.horizontal, 11)
                    .background(store.lang == l ? NX.muted : Color.clear,
                                in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
                .buttonStyle(.plain)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .nexusCard()
    }
}

// MARK: - Appearance

/// In-app light/dark switch, independent of the iOS Settings toggle.
struct AppearanceCard: View {
    @State private var store = AppAppearance.shared

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(T("APPEARANCE")).font(NXFont.text(11, .bold)).tracking(0.5).foregroundStyle(NX.mutedFg)
            HStack(spacing: 8) {
                ForEach(AppTheme.allCases) { t in
                    let on = store.theme == t
                    Button { store.theme = t } label: {
                        VStack(spacing: 6) {
                            Image(systemName: t.icon).font(.system(size: 17, weight: .semibold))
                                .foregroundStyle(on ? Color.white : NX.mutedFg)
                            Text(t.label).font(NXFont.text(13, .semibold))
                                .foregroundStyle(on ? Color.white : NX.mutedFg)
                                .lineLimit(1).minimumScaleFactor(0.75)
                        }
                        .frame(maxWidth: .infinity).padding(.vertical, 12)
                        // The chosen theme in the violet accent, like every checked choice (R-18, owner 19 Oct 2026).
                        .background(on ? NX.violetFill : NX.muted.opacity(0.5),
                                    in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .nexusCard()
    }
}

// MARK: - Push diagnostics

/// Everything you need to answer "is push actually working on this phone?", because until now
/// nothing in the app could tell you. The APNs token in particular lived only in UserDefaults —
/// and without it you cannot send yourself a test push from Apple's Push Notifications Console.

// MARK: - Security (change own password)

struct SecurityCard: View {
    @Environment(\.horizontalSizeClass) private var hSize
    @State private var current = ""
    @State private var new1 = ""
    @State private var new2 = ""
    @State private var busy = false
    @State private var msg: (text: String, ok: Bool)?

    /// Regular width is the web's Password card: the fields side by side and Change password at the right.
    /// It has the repeat field too, as the phone and the web do (UI tour run 11, PD-5 / MC-5).
    private var web: Bool { hSize == .regular }
    /// Said under the fields once the repeat has been typed and differs.
    private var mismatch: Bool { !new2.isEmpty && new1 != new2 }
    /// The server (and the web) take a new password of 8 characters or more, counted in UTF-16 units as
    /// zod counts them; the app said and checked "min 6", so a 6- or 7-character password passed here and
    /// was refused by the server (run 10).
    private var valid: Bool { !current.isEmpty && new1.utf16.count >= 8 && new1 == new2 }

    var body: some View {
        if web { webBody } else { phoneBody }
    }

    private var phoneBody: some View {
        VStack(alignment: .leading, spacing: 10) {
            // Title case like the web's card title, not a shouted caps label (UI tour run 7).
            Text(T("Password")).font(NXFont.text(17, .semibold)).foregroundStyle(NX.foreground)
                .accessibilityAddTraits(.isHeader)
            // Labelled fields with the length rule under the new one, as on the web; placeholders alone
            // vanished once typing began (UI tour run 15, R15-I-05).
            passwordFields
            if mismatch && msg == nil {
                Text(T("Those passwords don't match.")).font(NXFont.text(12, .semibold)).foregroundStyle(NX.danger)
            }
            if let msg { Text(msg.text).font(NXFont.text(12, .semibold)).foregroundStyle(msg.ok ? NX.success : NX.danger) }
            // Near-black like the web's primary, not the old violet fill.
            Button { Task { await change() } } label: {
                HStack(spacing: 6) { if busy { ProgressView().scaleEffect(0.7).tint(NX.background) }; Text(T("Change password")) }
                    .font(NXFont.text(14, .semibold)).foregroundStyle(NX.background)
                    .frame(maxWidth: .infinity).padding(.vertical, 11)
                    // Near-black always; the disabled plain button dims it (web: 50 %). It was white text on
                    // a pale grey fill, dimmed once more by the disabled button: unreadable (UI tour run 5).
                    .background(NX.onyx, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }.buttonStyle(.plain).disabled(busy || !valid)
        }
        .nexusCard()
    }

    private var webBody: some View {
        // The same card and inset as Passkeys and Active sessions below it: the 24 pt card sat its fields
        // 8 pt further in (UI tour run 15, Q-IB29).
        Group {
            VStack(alignment: .leading, spacing: 16) {
                Text(T("Password")).font(NXFont.text(17, .semibold)).foregroundStyle(NX.foreground)
                    .accessibilityAddTraits(.isHeader)
                // Side by side while every label fits on one line, stacked otherwise: in a narrow iPad column
                // the labels wrapped and the three fields sat at different heights (UI tour run 14, P-I8).
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .top, spacing: 16) { passwordFields }
                    VStack(alignment: .leading, spacing: 12) { passwordFields }
                }
                HStack(spacing: 10) {
                    Spacer(minLength: 0)
                    if mismatch && msg == nil {
                        Text(T("Those passwords don't match.")).font(NXFont.text(13, .semibold)).foregroundStyle(NX.danger)
                    }
                    if let msg {
                        Text(msg.text).font(NXFont.text(13, .semibold)).foregroundStyle(msg.ok ? NX.success : NX.danger)
                    }
                    Button { Task { await change() } } label: {
                        HStack(spacing: 6) {
                            if busy { ProgressView().controlSize(.small).tint(NX.background) }
                            Text(T("Change password"))
                        }
                    }
                    // The style dims a disabled button to 50 % itself; another .opacity(0.5) made it 25 %.
                    .buttonStyle(.nxPrimary)
                    .disabled(busy || !valid)
                }
            }
        }
        .nexusCard()
    }

    @ViewBuilder private var passwordFields: some View {
        webSecure(T("Current password"), $current)
        webSecure(T("New password"), $new1, hint: T("At least 8 characters"),
                  hintIsError: !new1.isEmpty && new1.utf16.count < 8)
        webSecure(T("Repeat new password"), $new2)
    }

    private func webSecure(_ label: String, _ text: Binding<String>, hint: String? = nil, hintIsError: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).font(NXFont.text(13, .medium)).foregroundStyle(NX.mutedFg)
                .lineLimit(1).fixedSize(horizontal: true, vertical: false)
            SecureField("", text: text)
                .font(NXFont.text(15))
                .textFieldStyle(.plain)
                .padding(.horizontal, 12)
                .frame(maxWidth: .infinity, minHeight: 40, alignment: .leading)
                .nxSoftField(radius: 8)
                .accessibilityLabel(label)
            if let hint {
                Text(hint).font(NXFont.text(11)).foregroundStyle(hintIsError ? NX.danger : NX.mutedFg)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    private func change() async {
        busy = true; msg = nil; defer { busy = false }
        do {
            try await APIClient.shared.changePassword(current: current, new: new1)
            msg = (web ? T("Password updated.") : T("Password changed ✓"), true)
            current = ""; new1 = ""; new2 = ""
        }
        catch { msg = (web ? T("Couldn't change it. Check your current password.") : T("Failed — check your current password."), false) }
    }
}

// MARK: - Passkeys

/// Enrol this device's Face ID / Touch ID as a passkey (wording per device: PlatformWording). Strictly additive: the password form in
/// SecurityCard above keeps working, and nothing here can take it away.
struct PasskeyCard: View {
    @State private var busy = false
    @State private var msg: (text: String, ok: Bool)?
    @State private var passkeys: [PasskeyInfo] = []
    @State private var loading = true
    @State private var loadFailed = false
    /// The row whose revoke button was tapped — this is what presents the confirmation. Revoking
    /// destroys the credential server-side, so it must never happen on a single tap.
    @State private var revokeTarget: PasskeyInfo?
    /// id of the passkey being revoked right now, so only that row shows a spinner.
    @State private var revoking: String?
    @State private var deviceName = ""
    @Environment(\.horizontalSizeClass) private var hSize

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            // A card title like "Password" and "Active sessions", not a small caps label (UI tour run 14, P-I9).
            Text(T("Passkeys")).font(NXFont.text(17, .semibold)).foregroundStyle(NX.foreground)
                .accessibilityAddTraits(.isHeader)
            Text(PlatformWording.biometric(
                faceID: "Sign in with Face ID or Touch ID instead of typing your password. Your password keeps working.",
                touchID: "Sign in with Touch ID instead of typing your password. Your password keeps working.",
                other: "Sign in with a passkey instead of typing your password. Your password keeps working."))
                .font(NXFont.text(11)).foregroundStyle(NX.mutedFg)
            // The web's order (UI tour run 16, R16-B-23): name the device and add, then "Your passkeys".
            addForm
            if let msg {
                Text(msg.text).font(NXFont.text(12, .semibold)).foregroundStyle(msg.ok ? NX.success : NX.danger)
            }
            Divider().overlay(NX.border).padding(.vertical, 4)
            HStack(spacing: 4) {
                Text(T("Your passkeys")).font(NXFont.text(14, .semibold)).foregroundStyle(NX.foreground)
                if !passkeys.isEmpty {
                    Text("(\(AppNumber.int(passkeys.count)))").font(NXFont.text(12)).foregroundStyle(NX.mutedFg)
                }
            }
            .accessibilityAddTraits(.isHeader)
            enrolled
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .nexusCard()
        .task { await load() }
        .alert(revokeTitle,
                            isPresented: Binding(get: { revokeTarget != nil }, set: { if !$0 { revokeTarget = nil } })) {
            Button(T("Revoke"), role: .destructive) {
                if let p = revokeTarget { revokeTarget = nil; Task { await revoke(p) } }
            }
            Button(T("Cancel"), role: .cancel) { revokeTarget = nil }
        } message: {
            Text(T("That passkey stops working everywhere it was saved. This cannot be undone."))
        }
    }

    /// Built outside the `.alert(…)` call so the label lookup never has to happen
    /// inside a string interpolation.
    private var revokeTitle: String {
        guard let p = revokeTarget else { return "" }
        return "\(T("Revoke")) \"\(displayLabel(p))\"?"
    }

    /// The enrolled list, its own property because the card's VStack is already close to
    /// ViewBuilder's ten-child ceiling.
    @ViewBuilder
    private var enrolled: some View {
        if loading {
            ProgressView().tint(NX.violetText).frame(maxWidth: .infinity).padding(.vertical, 8)
        } else if loadFailed {
            Text(T("Couldn't load your passkeys."))
                .font(NXFont.text(12, .semibold)).foregroundStyle(NX.danger)
        } else if passkeys.isEmpty {
            Text(PlatformWording.biometric(
                faceID: "No passkeys yet — add one and this device can sign you in with Face ID.",
                touchID: "No passkeys yet — add one and this device can sign you in with Touch ID.",
                other: "No passkeys yet — add one and this device can sign you in without your password."))
                .font(NXFont.text(12)).foregroundStyle(NX.mutedFg)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, 10).padding(.horizontal, 11)
                .background(NX.muted.opacity(0.3), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        } else {
            VStack(spacing: 6) { ForEach(passkeys) { p in row(p) } }
        }
    }

    private func row(_ p: PasskeyInfo) -> some View {
        HStack(spacing: 10) {
            Image(systemName: "key.fill").font(.system(size: 14, weight: .semibold)).foregroundStyle(NX.violetText)
                .frame(width: 32, height: 32)
                .background(NX.violet.opacity(0.12), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
            VStack(alignment: .leading, spacing: 2) {
                Text(displayLabel(p)).font(NXFont.text(14, .semibold)).foregroundStyle(NX.foreground).lineLimit(1)
                Text(detail(p)).font(NXFont.text(11)).foregroundStyle(NX.mutedFg).lineLimit(2)
            }
            Spacer(minLength: 6)
            Button { revokeTarget = p } label: {
                Group {
                    if revoking == p.id {
                        ProgressView().scaleEffect(0.6).tint(NX.danger)
                    } else {
                        Image(systemName: "trash").font(.system(size: 13, weight: .semibold)).foregroundStyle(NX.danger)
                    }
                }
                .frame(width: 30, height: 30)
                .background(NX.danger.opacity(0.10), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
            }
            .buttonStyle(.plain)
            .disabled(busy || revoking != nil)
        }
        .padding(.vertical, 6).padding(.horizontal, 8)
        .background(NX.muted.opacity(0.3), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    /// The device's name for the new passkey (empty = this device's own name), and Add beside it.
    @ViewBuilder private var addForm: some View {
        let field = TextField(T("Device name (e.g. MacBook Pro)"), text: $deviceName)
            .font(NXFont.text(14))
            .textInputAutocapitalization(.words).autocorrectionDisabled()
            .padding(.horizontal, 12).frame(minHeight: 40)
            .nxSoftField(radius: 10)
        if hSize == .regular {
            HStack(spacing: 8) { field; addButton.fixedSize() }
        } else {
            VStack(spacing: 8) { field; addButton }
        }
    }

    private var addButton: some View {
        Button { Task { await add() } } label: {
            HStack(spacing: 6) {
                if busy {
                    ProgressView().scaleEffect(0.7).tint(.white)
                } else {
                    Image(systemName: "key.fill").font(.system(size: 13, weight: .bold))
                }
                Text(T("Add passkey"))
            }
            // The web's near-black primary (UI tour run 15, Q-IB22), not violet.
            .font(NXFont.text(13, .bold)).foregroundStyle(NX.background)
            .frame(maxWidth: hSize == .regular ? nil : .infinity).padding(.horizontal, 16).padding(.vertical, 10)
            .background(busy ? NX.mutedFg.opacity(0.4) : NX.onyx,
                        in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        .buttonStyle(.plain)
        .disabled(busy)
    }

    /// A passkey enrolled from a browser can arrive with no label at all.
    private func displayLabel(_ p: PasskeyInfo) -> String {
        let name = (p.label ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return name.isEmpty ? T("Unnamed passkey") : name
    }

    /// "Added 3 Sep 2026 · Last used 5 Sep 2026, 09:12" — the ISO strings never reach the screen.
    private func detail(_ p: PasskeyInfo) -> String {
        var parts: [String] = []
        if let added = ProjDate.parse(p.createdAt) {
            parts.append("\(T("Added")) \(ProjDate.fmt("d MMM yyyy").string(from: added))")
        }
        if let used = ProjDate.parse(p.lastUsedAt) {
            parts.append("\(T("Last used")) \(ProjDate.fmt("d MMM yyyy, HH:mm").string(from: used))")
        } else {
            parts.append(T("Never used"))
        }
        return parts.joined(separator: " · ")
    }

    /// `spinner: false` for the refresh after adding or revoking: the list is already on screen and
    /// swapping it for a ProgressView reads as a glitch.
    @MainActor
    private func load(spinner: Bool = true) async {
        if spinner { loading = true }
        defer { loading = false }
        do {
            passkeys = try await APIClient.shared.passkeyList()
            loadFailed = false
        } catch {
            // Keep whatever is already listed; only an empty card gets the error in its place.
            loadFailed = passkeys.isEmpty
        }
    }

    /// @MainActor because PasskeyManager presents system UI, and because `busy`/`msg` are @State.
    @MainActor
    private func add() async {
        busy = true; msg = nil; defer { busy = false }
        do {
            // What the person will see next to this device in the web app's passkey list. iOS gives
            // a generic model name ("iPhone") rather than the user-set device name, which is fine.
            let named = deviceName.trimmingCharacters(in: .whitespacesAndNewlines)
            try await PasskeyManager.register(label: named.isEmpty ? UIDevice.current.name : named)
            msg = (T("Passkey added ✓"), true)
            await load(spinner: false)
        } catch PasskeyError.canceled {
            // Closing Face ID is a decision, not a failure. Say nothing at all.
        } catch {
            msg = ((error as? LocalizedError)?.errorDescription ?? T("Couldn't add the passkey. Try again."), false)
        }
    }

    @MainActor
    private func revoke(_ p: PasskeyInfo) async {
        revoking = p.id; msg = nil
        defer { revoking = nil }
        do {
            try await APIClient.shared.passkeyRevoke(id: p.id)
            msg = (T("Passkey revoked ✓"), true)
        } catch APIError.http(let code, _) where code == 404 {
            // Already gone on the server, so the list was merely stale: the reload below IS the fix,
            // and calling that a failure would be a lie.
        } catch {
            msg = (T("Couldn't revoke the passkey. Try again."), false)
        }
        await load(spinner: false)
    }
}

/// Avatar image (AsyncImage) with an initial fallback.
struct AvatarView: View {
    let url: String?
    let initial: String
    var size: CGFloat = 36
    var userId: String? = nil
    var name: String? = nil
    @State private var showPresence = false
    private var presence: PresenceStatus? { size >= 16 ? PresenceStore.shared.status(userId) : nil }
    private var presenceLabel: String {
        guard let presence else { return name ?? initial }
        return (name ?? initial) + " · " + presence.localizedLabel(AppLanguage.shared.lang.rawValue)
    }
    private var resolved: URL? {
        guard let url, !url.isEmpty else { return nil }
        return URL(string: url.hasPrefix("http") ? url : Config.baseURL.absoluteString + url)
    }
    var body: some View {
        ZStack {
            Circle().fill(NX.accentBg)
            if let resolved {
                // A face stays a face under Smart Invert.
                CachedImage(url: resolved) { img in img.resizable().scaledToFill().accessibilityIgnoresInvertColors() } placeholder: { initialText }
                    .clipShape(Circle())
            } else { initialText }
        }
        .frame(width: size, height: size)
        .overlay(Circle().strokeBorder(NX.border, lineWidth: 0.5))
        .overlay(alignment: .bottomTrailing) {
            if let presence {
                PresenceDot(tone: presence.tone, size: min(16, max(7, size * 0.3)))
                    .padding(2).background(NX.background, in: Circle()).offset(x: 2, y: 2)
            }
        }
        .accessibilityElement(children: .ignore).accessibilityLabel(presenceLabel)
        .accessibilityIdentifier(userId.map { "presence.avatar." + $0 } ?? "avatar")
        .help(presenceLabel)
        .simultaneousGesture(LongPressGesture().onEnded { _ in if presence != nil { showPresence = true } })
        .popover(isPresented: $showPresence) { Text(presenceLabel).font(NXFont.text(13)).padding(14).accessibilityIdentifier("presence.tooltip").presentationCompactAdaptation(.popover) }
    }
    private var initialText: some View {
        Text(initial).font(NXFont.text(size * 0.36, .bold)).foregroundStyle(NX.violetText)
    }
}
