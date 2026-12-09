import SwiftUI

// Workspace invitations for the signed-in person (owner, 9 Dec 2026): an existing account is no longer added to a
// workspace without consent, it gets an invitation and joins only by accepting it here. Opened from the banner on
// Home and in Settings, from the `workspace_invite` notification row and its push (`invitationId`), and from a
// `/invitations?id=` link. The web's page is apps/web/src/routes/_app/invitations.tsx; same wording.

/// The pending invitations, shared by the banners and the screen so one load serves all of them.
@MainActor
@Observable
final class WorkspaceInvitationStore {
    static let shared = WorkspaceInvitationStore()
    private(set) var invitations: [MyWorkspaceInvitation] = []
    private(set) var loaded = false

    /// Quiet on failure: an older server without the route, or no connection, simply shows no banner.
    func refresh() async {
        guard let list = try? await APIClient.shared.myWorkspaceInvitations() else { loaded = true; return }
        invitations = list
        loaded = true
    }

    func drop(_ id: String) { invitations.removeAll { $0.id == id } }
}

/// What InvitationsView was asked to open: `/invitations?id=<id>` or the push's `invitationId`. Fresh id per tap so
/// the same link twice still presents.
struct NXInvitationsRequest: Identifiable, Hashable {
    let id = UUID()
    let focusId: String?
}

extension WorkspaceInvitationError: LocalizedError {
    var errorDescription: String? {
        switch refusal {
        case .gone: return T("This invitation doesn't exist any more.")
        case .expired: return T("This invitation has expired. Ask for a new one.")
        case .changed: return T("This invitation was changed since you opened it. Check the new details and try again.")
        case .answered("accepted"): return T("This invitation was already accepted.")
        case .answered("declined"): return T("This invitation was already declined.")
        case .answered: return T("This invitation was cancelled.")
        case .invalid: return T("This invitation is no longer valid. Ask for a new one.")
        case .notWorkspaceMember, .versionRequired, .other:
            if let serverMessage, !serverMessage.isEmpty { return T(serverMessage) }
            return T("Something went wrong. Try again.")
        }
    }
}

/// "Expires 22 Dec" from the server's ISO instant.
func invitationExpiryText(_ iso: String?) -> String? {
    guard let iso, let d = AppVersionGate.parseInstant(iso) else { return nil }
    return AppDateLocale.shortDate(d)
}

struct InvitationsView: View {
    var focusId: String? = nil
    @Environment(\.dismiss) private var dismiss
    private let store = WorkspaceInvitationStore.shared
    @State private var loading = true
    @State private var personal: WorkspaceJoinStatus.Personal?
    @State private var absorb: [String: Bool] = [:]
    @State private var busy: String?
    @State private var declining: MyWorkspaceInvitation?
    @State private var problem: String?
    @State private var joined: Joined?

    struct Joined: Identifiable {
        let id = UUID()
        let workspace: String
        let staysMain: Bool
        let kept: [String]
    }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Text(T("Workspaces that invited you. You join only when you accept."))
                        .font(NXFont.text(13)).foregroundStyle(NX.mutedFg).fixedSize(horizontal: false, vertical: true)
                    if loading && store.invitations.isEmpty {
                        ProgressView().tint(NX.violetText).frame(maxWidth: .infinity).padding(.vertical, 24)
                    } else if store.invitations.isEmpty {
                        EmptyState(icon: "envelope.open", title: T("No pending invitations"),
                                   subtitle: focusId != nil ? T("This invitation was already answered, cancelled or has expired.") : T("When a workspace invites you, it shows up here."),
                                   compact: true)
                    } else {
                        ForEach(store.invitations) { inv in
                            card(inv).id(inv.id)
                        }
                    }
                }
                .padding(16)
            }
            // Once loaded (the banner may have loaded the list already, so not on a count change).
            .onChange(of: loading) {
                if !loading, let focusId { withAnimation { proxy.scrollTo(focusId, anchor: .center) } }
            }
        }
        .background(NX.background)
        .navigationTitle(T("Workspace invitations"))
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .refreshable { await load() }
        .alert(T("Decline the invitation to {workspace}?").replacingOccurrences(of: "{workspace}", with: declining?.workspaceName ?? ""),
               isPresented: Binding(get: { declining != nil }, set: { if !$0 { declining = nil } }), presenting: declining) { inv in
            Button(T("Cancel"), role: .cancel) {}
            Button(T("Decline"), role: .destructive) { Task { await decline(inv) } }
        } message: { _ in
            Text(T("You won't join. They can invite you again later."))
        }
        .alert(T("Couldn't answer the invitation"), isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })) {
            Button(T("OK"), role: .cancel) {}
        } message: {
            Text(problem ?? "")
        }
        .alert(T("You joined {name}.").replacingOccurrences(of: "{name}", with: joined?.workspace ?? ""),
               isPresented: Binding(get: { joined != nil }, set: { if !$0 { finishJoin() } }), presenting: joined) { _ in
            // Dismissing runs the binding's setter, which finishes the join; the button itself does nothing more.
            Button(T("OK"), role: .cancel) {}
        } message: { j in
            if j.staysMain {
                if j.kept.isEmpty {
                    Text(T("Your old workspace stays your main workspace. You have joined {workspace} as well.").replacingOccurrences(of: "{workspace}", with: j.workspace))
                } else {
                    Text(T("Your other workspace ({names}) isn't empty, so it stays and is still your main workspace. You have joined {workspace} as well.")
                        .replacingOccurrences(of: "{names}", with: j.kept.joined(separator: ", "))
                        .replacingOccurrences(of: "{workspace}", with: j.workspace))
                }
            } else {
                Text(T("{workspace} is now your main workspace.").replacingOccurrences(of: "{workspace}", with: j.workspace))
            }
        }
    }

    private func card(_ inv: MyWorkspaceInvitation) -> some View {
        let inviter = inv.inviter.name.flatMap { $0.isEmpty ? nil : $0 } ?? T("Someone")
        let isBusy = busy == inv.id
        return VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 12) {
                AvatarView(url: inv.inviter.avatar, initial: String(inviter.prefix(1)).uppercased(), size: 40, userId: inv.inviter.id, name: inviter)
                VStack(alignment: .leading, spacing: 2) {
                    Text(inv.workspaceName).font(NXFont.text(17, .semibold)).foregroundStyle(NX.foreground)
                        .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
                    Text(T("{name} invited you as {role}.").replacingOccurrences(of: "{name}", with: inviter).replacingOccurrences(of: "{role}", with: orgRoleLabel(inv.role)))
                        .font(NXFont.text(14)).foregroundStyle(NX.mutedFg).fixedSize(horizontal: false, vertical: true)
                    if let exp = invitationExpiryText(inv.expiresAt) {
                        Text(T("Expires {date}").replacingOccurrences(of: "{date}", with: exp)).font(NXFont.text(12)).foregroundStyle(NX.mutedFg)
                    }
                }
                Spacer(minLength: 0)
            }
            if let personal {
                Toggle(isOn: Binding(get: { absorb[inv.id] ?? (inv.suggestAbsorbPersonalWorkspace ?? false) }, set: { absorb[inv.id] = $0 })) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(T("Leave my empty personal workspace “{name}”").replacingOccurrences(of: "{name}", with: personal.name ?? ""))
                            .font(NXFont.text(14, .medium)).foregroundStyle(NX.foreground).fixedSize(horizontal: false, vertical: true)
                        Text(T("{workspace} becomes your main workspace. It is only removed if nothing is in it; otherwise it stays.").replacingOccurrences(of: "{workspace}", with: inv.workspaceName))
                            .font(NXFont.text(12)).foregroundStyle(NX.mutedFg).fixedSize(horizontal: false, vertical: true)
                    }
                }
                .tint(NX.violet)
                .disabled(isBusy)
                .padding(12)
                .background(NX.muted.opacity(0.4), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            HStack(spacing: 10) {
                Button { declining = inv } label: {
                    Label(T("Decline"), systemImage: "xmark").frame(maxWidth: .infinity)
                }
                .buttonStyle(NXButtonStyle(kind: .bordered))
                .frame(minHeight: 44)
                Button { Task { await accept(inv) } } label: {
                    HStack(spacing: 6) {
                        if isBusy { ProgressView().tint(NX.background) } else { Image(systemName: "checkmark") }
                        Text(T("Accept"))
                    }
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(NXButtonStyle(kind: .primary))
                .frame(minHeight: 44)
            }
            .disabled(busy != nil)
        }
        .nexusCard()
        .overlay {
            if inv.id == focusId {
                RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(NX.violet.opacity(0.6), lineWidth: 2)
            }
        }
    }

    private func load() async {
        async let status = try? APIClient.shared.workspaceJoinStatus()
        await store.refresh()
        // Only an account whose workspaces have nobody else in them has a personal workspace to leave.
        personal = await status?.personalWorkspace
        loading = false
    }

    private func accept(_ inv: MyWorkspaceInvitation) async {
        busy = inv.id; defer { busy = nil }
        let absorbAsked = personal != nil && (absorb[inv.id] ?? (inv.suggestAbsorbPersonalWorkspace ?? false))
        do {
            let r = try await APIClient.shared.acceptWorkspaceInvitation(id: inv.id, version: inv.version, absorbPersonalWorkspace: absorbAsked)
            store.drop(inv.id)
            joined = Joined(workspace: r.workspaceName ?? inv.workspaceName,
                            staysMain: WorkspaceInvitationRules.oldWorkspaceStaysMain(absorbAsked: absorbAsked, kept: r.kept),
                            kept: r.kept ?? [])
        } catch {
            fail(error)
        }
    }

    private func decline(_ inv: MyWorkspaceInvitation) async {
        busy = inv.id; defer { busy = nil }
        do {
            try await APIClient.shared.declineWorkspaceInvitation(id: inv.id, version: inv.version)
            store.drop(inv.id)
        } catch {
            fail(error)
        }
    }

    /// Any refusal reloads the list: a changed invitation shows its new role and expiry before the person answers
    /// again (never retried by itself); an answered, cancelled or expired one drops out.
    private func fail(_ error: Error) {
        problem = (error as? LocalizedError)?.errorDescription ?? T("Something went wrong. Try again.")
        Task { await store.refresh() }
    }

    /// The server does not switch the active workspace; everything workspace-scoped loads again from what it now picks.
    private func finishJoin() {
        joined = nil
        Task {
            await Viewer.shared.reload()
            NotificationCenter.default.post(name: .nexusWorkspaceChanged, object: nil)
        }
        if store.invitations.isEmpty { dismiss() }
    }
}

/// A slim line on Home and in Settings while an invitation waits (owner, 9 Dec 2026). Banner only: no badge, no new
/// menu entry. Draws nothing when there is none.
struct WorkspaceInvitesBanner: View {
    /// Around the banner only when it shows, so an empty one takes no room in the page.
    var insets = EdgeInsets()
    @Environment(AppRouter.self) private var router
    private let store = WorkspaceInvitationStore.shared

    var body: some View {
        // A VStack, not a Group: it exists even when empty, so `.task` still runs and the banner can appear.
        VStack(spacing: 0) {
            if !store.invitations.isEmpty {
                Button { router.invitationsRequest = NXInvitationsRequest(focusId: store.invitations.count == 1 ? store.invitations[0].id : nil) } label: {
                    HStack(spacing: 10) {
                        Image(systemName: "envelope.open").font(.system(size: 15, weight: .semibold)).foregroundStyle(NX.violetText)
                        Text(text).font(NXFont.text(14)).foregroundStyle(NX.foreground)
                            .frame(maxWidth: .infinity, alignment: .leading).fixedSize(horizontal: false, vertical: true)
                        Text(T("View")).font(NXFont.text(13, .bold)).foregroundStyle(NX.background)
                            .padding(.horizontal, 12).padding(.vertical, 7).background(NX.onyx, in: Capsule())
                    }
                    .padding(.horizontal, 12).padding(.vertical, 10)
                    .background(NX.violet.opacity(0.08), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(NX.violet.opacity(0.25)))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("workspace-invites.banner")
                .padding(insets)
            }
        }
        .task { await store.refresh() }
    }

    private var text: String {
        if store.invitations.count == 1 {
            return T("You're invited to join {workspace}.").replacingOccurrences(of: "{workspace}", with: store.invitations[0].workspaceName)
        }
        return T("%d workspace invitations are waiting for you.").replacingOccurrences(of: "%d", with: AppNumber.localInt(store.invitations.count))
    }
}

/// "Invitation sent": an OK-only alert for the places that used to say a person was added or joined (Control Room
/// join, the team pickers). On its own background so it never competes with the screen's other alerts.
extension View {
    func invitationNotice(_ notice: Binding<String?>, title: String = T("Invitation sent")) -> some View {
        background {
            Color.clear.alert(title, isPresented: Binding(get: { notice.wrappedValue != nil }, set: { if !$0 { notice.wrappedValue = nil } })) {
                Button(T("OK"), role: .cancel) { notice.wrappedValue = nil }
            } message: {
                Text(notice.wrappedValue ?? "")
            }
        }
    }
}

/// The team pickers' line for someone who was only invited to the workspace (same wording as the web).
func teamInvitedNotice(_ r: TeamAddMemberResponse) -> String? {
    let names = r.invitedNames
    guard !names.isEmpty else { return nil }
    return names.map { T("{name} is not in this workspace yet, so an invitation was sent. Add them to the team after they accept.").replacingOccurrences(of: "{name}", with: $0) }
        .joined(separator: "\n")
}
