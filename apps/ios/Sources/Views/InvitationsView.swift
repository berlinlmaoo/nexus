import SwiftUI

// Workspace invitations for the signed-in person (owner, 9 Dec 2026): an existing account is no longer added to a
// workspace without consent, it gets an invitation and joins only by accepting it here. Opened from the banner on
// Home and in Settings, from the `workspace_invite` notification row and its push (`invitationId`), and from a
// `/invitations?id=` link. The web's page is apps/web/src/routes/_app/invitations.tsx; same wording.

/// The pending invitations, shared by the banners and the screen so one load serves all of them. Bound to the
/// signed-in account (InvitationListState): AuthStore resets it on sign-out, sign-in and an identity change, a
/// response for an older session is dropped, and a failed load shows no list rather than the previous one. The
/// screen shows that failure with Try again; the banners stay quiet.
@MainActor
@Observable
final class WorkspaceInvitationStore {
    static let shared = WorkspaceInvitationStore()
    private var state = InvitationListState<MyWorkspaceInvitation>()

    /// The list of the account that is signed in now; empty for anybody else.
    func invitations(for owner: String?) -> [MyWorkspaceInvitation] { state.visible(for: owner) }
    func loaded(for owner: String?) -> Bool { owner != nil && owner == state.owner && state.loaded }
    /// Why the last load for this account failed, for the screen's error state; nil when it loaded.
    func failure(for owner: String?) -> Error? {
        guard owner != nil, owner == state.owner, state.failed else { return nil }
        return lastError
    }
    private var lastError: Error?

    /// A failure (an older server without the route, or no connection) leaves no list, so no banner.
    func refresh(owner: String?) async {
        guard let owner else { reset(); return }
        let ticket = state.begin(owner: owner)
        do {
            let list = try await APIClient.shared.myWorkspaceInvitations()
            if state.finish(ticket, list) { lastError = nil }
        } catch {
            if state.finish(ticket, nil) { lastError = error }
        }
    }

    func drop(_ id: String) { state.remove { $0.id == id } }

    /// Sign-out, sign-in or another identity: nothing of the old list survives, and fetches in flight are void.
    func reset() { state.reset(); lastError = nil }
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
        case .deleteNotEligible, .deleteIdInvalid:
            // The server says why that workspace can't be deleted; nothing was accepted or deleted.
            if let serverMessage, !serverMessage.isEmpty { return T(serverMessage) }
            return T("That workspace can't be deleted. Nothing changed; you can accept without deleting it.")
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
    @Environment(AuthStore.self) private var auth
    @Environment(AppRouter.self) private var router
    private let store = WorkspaceInvitationStore.shared
    @State private var loading = true
    /// Per invitation: the one workspace the person agreed to delete (nil: none). Unset rows use the initial choice.
    @State private var deleteChoice: [String: String?] = [:]
    @State private var busy: String?
    @State private var declining: MyWorkspaceInvitation?
    @State private var problem: String?
    @State private var joined: Joined?

    struct Joined: Identifiable {
        let id = UUID()
        let workspace: String
        /// The one workspace the person agreed to delete, when the server deleted it.
        let deleted: String?
    }

    private var owner: String? { auth.session?.userId }
    private var list: [MyWorkspaceInvitation] { store.invitations(for: owner) }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Text(T("Workspaces that invited you. You join only when you accept."))
                        .font(NXFont.text(13)).foregroundStyle(NX.mutedFg).fixedSize(horizontal: false, vertical: true)
                    if loading && list.isEmpty {
                        ProgressView().tint(NX.violetText).frame(maxWidth: .infinity).padding(.vertical, 24)
                    } else if list.isEmpty, let failure = store.failure(for: owner) {
                        LoadErrorView(error: failure, what: T("your invitations"),
                                      retry: { Task { loading = true; await load() } }, compact: true)
                    } else if list.isEmpty {
                        EmptyState(icon: "envelope.open", title: T("No pending invitations"),
                                   subtitle: focusId != nil ? T("This invitation was already answered, cancelled or has expired.") : T("When a workspace invites you, it shows up here."),
                                   compact: true)
                    } else {
                        ForEach(list) { inv in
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
        .alert(T("You joined {workspace}.").replacingOccurrences(of: "{workspace}", with: joined?.workspace ?? ""),
               isPresented: Binding(get: { joined != nil }, set: { if !$0 { finishJoin() } }), presenting: joined) { _ in
            // Dismissing runs the binding's setter, which finishes the join; the button itself does nothing more.
            Button(T("OK"), role: .cancel) {}
        } message: { j in
            if let deleted = j.deleted {
                Text(T("{name} was deleted.").replacingOccurrences(of: "{name}", with: deleted))
            }
        }
    }

    private func chosenDelete(_ inv: MyWorkspaceInvitation) -> String? {
        let choice = deleteChoice[inv.id] ?? WorkspaceInvitationRules.initialDeleteChoice(suggested: inv.suggestAbsorbPersonalWorkspace, deletable: inv.deletableWorkspaces)
        return WorkspaceInvitationRules.chosenDeleteId(choice, deletable: inv.deletableWorkspaces)
    }

    @ViewBuilder
    private func deleteControl(_ inv: MyWorkspaceInvitation, disabled: Bool) -> some View {
        let deletable = inv.deletableWorkspaces ?? []
        switch WorkspaceInvitationRules.deleteChoice(deletable) {
        case .none:
            EmptyView()
        case .one:
            Toggle(isOn: Binding(get: { chosenDelete(inv) == deletable[0].id }, set: { deleteChoice[inv.id] = $0 ? deletable[0].id : String?.none })) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(T("Also delete my empty workspace “{name}”").replacingOccurrences(of: "{name}", with: deletable[0].name))
                        .font(NXFont.text(14, .medium)).foregroundStyle(NX.foreground).fixedSize(horizontal: false, vertical: true)
                    Text(T("Only this workspace, and only if nothing is in it. Your other workspaces stay."))
                        .font(NXFont.text(12)).foregroundStyle(NX.mutedFg).fixedSize(horizontal: false, vertical: true)
                }
            }
            .tint(NX.violet)
            .disabled(disabled)
            .padding(12)
            .background(NX.muted.opacity(0.4), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        case .many:
            VStack(alignment: .leading, spacing: 6) {
                Text(T("Also delete one of my empty workspaces"))
                    .font(NXFont.text(14, .medium)).foregroundStyle(NX.foreground).fixedSize(horizontal: false, vertical: true)
                Text(T("Pick one, or keep them all. Only that workspace is deleted, and only if nothing is in it."))
                    .font(NXFont.text(12)).foregroundStyle(NX.mutedFg).fixedSize(horizontal: false, vertical: true)
                Picker(T("Also delete one of my empty workspaces"), selection: Binding(get: { chosenDelete(inv) }, set: { deleteChoice[inv.id] = $0 })) {
                    Text(T("Keep all my workspaces")).tag(String?.none)
                    ForEach(deletable) { w in
                        Text(T("Delete “{name}”").replacingOccurrences(of: "{name}", with: w.name)).tag(String?.some(w.id))
                    }
                }
                .pickerStyle(.menu)
                .tint(NX.violetText)
                .frame(minHeight: 44)
            }
            .disabled(disabled)
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(NX.muted.opacity(0.4), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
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
            deleteControl(inv, disabled: isBusy)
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
                RoundedRectangle(cornerRadius: 24, style: .continuous).strokeBorder(NX.violet.opacity(0.6), lineWidth: 2)
            }
        }
    }

    private func load() async {
        await store.refresh(owner: owner)
        loading = false
    }

    private func accept(_ inv: MyWorkspaceInvitation) async {
        busy = inv.id; defer { busy = nil }
        do {
            let r = try await APIClient.shared.acceptWorkspaceInvitation(id: inv.id, version: inv.version, deleteWorkspaceId: chosenDelete(inv))
            store.drop(inv.id)
            joined = Joined(workspace: r.workspaceName ?? inv.workspaceName, deleted: r.deletedWorkspace?.name)
        } catch {
            // A workspace that can't be deleted changed nothing: the invitation stays as it is, untoggled, so the
            // person can accept without deleting it.
            if let e = error as? WorkspaceInvitationError, e.refusal.keepsInvitation {
                deleteChoice[inv.id] = String?.none
                problem = e.errorDescription
                return
            }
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
        Task { await store.refresh(owner: owner) }
    }

    /// There is no workspace switch: data comes from every membership. The cached workspace and member data is
    /// dropped, the viewer reloads, and the person lands on Home with the new workspace in it.
    private func finishJoin() {
        joined = nil
        ResponseCache.clearAll()
        Task {
            await Viewer.shared.reload()
            NotificationCenter.default.post(name: .nexusWorkspaceChanged, object: nil)
        }
        router.go(.dashboard)
        dismiss()
    }
}

/// A slim line on Home and in Settings while an invitation waits (owner, 9 Dec 2026). Banner only: no badge, no new
/// menu entry. Draws nothing when there is none.
struct WorkspaceInvitesBanner: View {
    /// Around the banner only when it shows, so an empty one takes no room in the page.
    var insets = EdgeInsets()
    @Environment(AppRouter.self) private var router
    @Environment(AuthStore.self) private var auth
    private let store = WorkspaceInvitationStore.shared
    private var list: [MyWorkspaceInvitation] { store.invitations(for: auth.session?.userId) }

    var body: some View {
        // A VStack, not a Group: it exists even when empty, so `.task` still runs and the banner can appear.
        VStack(spacing: 0) {
            if !list.isEmpty {
                Button { router.invitationsRequest = NXInvitationsRequest(focusId: list.count == 1 ? list[0].id : nil) } label: {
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
        // Refetched whenever the signed-in account changes, so a new account never inherits the old banner.
        .task(id: auth.session?.userId) { await store.refresh(owner: auth.session?.userId) }
    }

    private var text: String {
        if list.count == 1 {
            return T("You're invited to join {workspace}.").replacingOccurrences(of: "{workspace}", with: list[0].workspaceName)
        }
        return T("%d workspace invitations are waiting for you.").replacingOccurrences(of: "%d", with: AppNumber.localInt(list.count))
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
