import Foundation

// Workspace invitations (owner, 9 Dec 2026): an existing account is no longer added to a workspace on the spot. It
// gets a pending invitation and joins only after accepting it (InvitationsView). This file is the pure part (models,
// how a refusal is read, the accept body), Foundation only, so Tests/WorkspaceInvitations runs it with swiftc. The
// web keeps the same rules in apps/web/src/lib/invitation-outcome.ts.

/// GET /api/workspaces/invitations: one of the viewer's own pending invitations.
struct MyWorkspaceInvitation: Decodable, Identifiable, Hashable, Sendable {
    struct Inviter: Decodable, Hashable, Sendable { let id: String; let name: String?; let avatar: String? }
    let id: String
    /// Sent back on accept / decline: the server refuses an answer to a version the person never saw.
    let version: Int
    let workspaceId: String
    let workspaceName: String
    let role: String
    let attendanceRole: String?
    /// The inviter's hint to delete an empty personal workspace; the invitee decides.
    let suggestAbsorbPersonalWorkspace: Bool?
    /// The empty workspaces the invitee may agree to delete on accept (never the inviting one). Nil: older server.
    let deletableWorkspaces: [NamedWorkspace]?
    let inviter: Inviter
    let createdAt: String?
    let expiresAt: String?
}

struct MyWorkspaceInvitations: Decodable, Sendable {
    let invitations: [MyWorkspaceInvitation]
}

/// A workspace named by id, as the server offers it for deletion and reports it deleted.
struct NamedWorkspace: Decodable, Hashable, Sendable, Identifiable {
    let id: String
    let name: String
}

/// POST /api/workspaces/invitations/[id]/accept.
struct AcceptedWorkspaceInvitation: Decodable, Sendable {
    let status: String?
    let workspaceId: String?
    let workspaceName: String?
    /// The one workspace the person agreed to delete, when it was deleted.
    let deletedWorkspace: NamedWorkspace?
    let joinedPrimaryTeam: Bool?
}

/// GET /api/workspaces/members/invitations: a pending invitation as the inviting side sees it (no phone number).
struct WorkspaceInvitationRow: Decodable, Identifiable, Hashable, Sendable {
    struct Person: Decodable, Hashable, Sendable { let id: String; let name: String?; let email: String?; let avatar: String? }
    let id: String
    /// Sent back on cancel (?version=).
    let version: Int
    let status: String?
    let expired: Bool?
    let role: String
    let attendanceRole: String?
    let invitee: Person
    let inviter: Person
    let createdAt: String?
    let expiresAt: String?

    var inviteeName: String {
        if let n = invitee.name?.trimmingCharacters(in: .whitespaces), !n.isEmpty { return n }
        return invitee.email ?? ""
    }
}

struct WorkspaceInvitationList: Decodable, Sendable {
    let workspaceId: String?
    let invitations: [WorkspaceInvitationRow]
}

/// POST /api/teams add-member. `invited`: accounts outside the team's workspace that only got a workspace invitation
/// and were NOT added to the team. Everything optional: an older server answers `{ success }`.
struct TeamAddMemberResponse: Decodable, Sendable {
    struct Invited: Decodable, Sendable { let id: String?; let name: String?; let email: String?; let invitationId: String?; let expiresAt: String? }
    let added: Int?
    let invited: [Invited]?

    /// The names to tell the manager about, name first and the email when there is none.
    var invitedNames: [String] {
        (invited ?? []).compactMap { u in
            if let n = u.name?.trimmingCharacters(in: .whitespaces), !n.isEmpty { return n }
            return u.email
        }
    }
}

/// Why an accept, decline or cancel was refused. The server contract branches on the HTTP status; only a 409 says more.
enum InvitationRefusal: Equatable, Sendable {
    /// 404: missing, or not the caller's.
    case gone
    /// 410.
    case expired
    /// 409 INVITATION_CHANGED: re-sent with another role or expiry since it was shown. Reload and show it again;
    /// never retry by itself.
    case changed
    /// 409 with `status`: answered or cancelled already.
    case answered(String)
    /// 409 "no longer valid" (the inviter may no longer give that role) or a lost race: only `{ error }`.
    case invalid
    /// 400 VERSION_REQUIRED (a client bug; never expected from this app).
    case versionRequired
    /// 403 NOT_WORKSPACE_MEMBER from teams add-member: show the server's sentence.
    case notWorkspaceMember
    /// 409 DELETE_WORKSPACE_NOT_ELIGIBLE: that workspace can't be deleted. Nothing was accepted or deleted, and the
    /// invitation is still pending at the same version. Show the server's sentence.
    case deleteNotEligible
    /// 400 INVALID_DELETE_WORKSPACE_ID / DELETE_WORKSPACE_ID_REQUIRED (a client bug; nothing happened either).
    case deleteIdInvalid
    case other

    /// The invitation is still pending as it was: keep it on screen so the person can accept without deleting.
    var keepsInvitation: Bool { self == .deleteNotEligible || self == .deleteIdInvalid }

    static func from(status: Int, json: [String: Any]?) -> InvitationRefusal {
        let code = json?["code"] as? String
        switch status {
        case 404: return .gone
        case 410: return .expired
        case 400 where code == "VERSION_REQUIRED": return .versionRequired
        case 403 where code == "NOT_WORKSPACE_MEMBER": return .notWorkspaceMember
        case 400 where code == "INVALID_DELETE_WORKSPACE_ID" || code == "DELETE_WORKSPACE_ID_REQUIRED": return .deleteIdInvalid
        case 409:
            if code == "DELETE_WORKSPACE_NOT_ELIGIBLE" { return .deleteNotEligible }
            if code == "INVITATION_CHANGED" { return .changed }
            if let s = json?["status"] as? String, ["accepted", "declined", "cancelled"].contains(s) { return .answered(s) }
            return .invalid
        default: return .other
        }
    }

    static func from(status: Int, data: Data) -> InvitationRefusal {
        from(status: status, json: (try? JSONSerialization.jsonObject(with: data)) as? [String: Any])
    }
}

/// A refused invitation call: the reading above, plus the server's own sentence for whatever it does not cover.
struct WorkspaceInvitationError: Error, Sendable {
    let status: Int
    let refusal: InvitationRefusal
    let serverMessage: String?
}

enum WorkspaceInvitationRules {
    /// Accept body: the version the person was shown, plus the one workspace they agreed to delete, only when they did.
    static func acceptBody(version: Int, deleteWorkspaceId: String?) -> [String: Any] {
        guard let id = deleteWorkspaceId, !id.isEmpty else { return ["version": version] }
        return ["version": version, "deleteWorkspaceId": id]
    }

    enum DeleteChoice: Equatable { case none, one, many }

    /// Not offered, one toggle, or a pick of one (or none) when several are offered.
    static func deleteChoice(_ deletable: [NamedWorkspace]?) -> DeleteChoice {
        switch deletable?.count ?? 0 {
        case 0: return .none
        case 1: return .one
        default: return .many
        }
    }

    /// Pre-ticked only when the inviter suggested it AND exactly one workspace is offered.
    static func initialDeleteChoice(suggested: Bool?, deletable: [NamedWorkspace]?) -> String? {
        guard suggested == true, let list = deletable, list.count == 1 else { return nil }
        return list[0].id
    }

    /// The id to send: only one of the offered workspaces, never a stale choice.
    static func chosenDeleteId(_ choice: String?, deletable: [NamedWorkspace]?) -> String? {
        guard let choice, (deletable ?? []).contains(where: { $0.id == choice }) else { return nil }
        return choice
    }

    /// POST /api/workspaces/members: invited (pending) rather than joined.
    static func isPending(_ status: String?) -> Bool { status == "pending" }

    static func cancelQuery(version: Int) -> String { "?version=\(version)" }

    /// Re-invite body (POST /api/workspaces/members): the saved role AND attendance role, so a re-invite never
    /// resets attendance to NONE (the server's default when the field is absent).
    static func reinviteBody(email: String, role: String, attendanceRole: String?, workspaceId: String) -> [String: Any] {
        var body: [String: Any] = ["email": email, "role": role, "workspaceId": workspaceId]
        if let a = attendanceRole, !a.isEmpty { body["attendanceRole"] = a }
        return body
    }
}

/// The signed-in person's invitation list, bound to the account that fetched it. A list from one account is never
/// shown to another: switching or ending the session clears it, a response that comes back for an older session
/// is dropped, and a failed load shows no list rather than the previous one.
struct InvitationListState<Item: Sendable>: Sendable {
    struct Ticket: Equatable, Sendable { let owner: String; let generation: Int }

    private(set) var owner: String?
    private(set) var generation = 0
    private(set) var items: [Item] = []
    private(set) var loaded = false
    /// The last fetch for this account failed: the screen shows an error with Try again, not "No pending invitations".
    private(set) var failed = false

    /// What the screen shows for the account that is signed in now: nothing for anybody else.
    func visible(for current: String?) -> [Item] {
        guard let current, current == owner else { return [] }
        return items
    }

    /// Before a fetch. A different account than the one the list belongs to empties it first.
    mutating func begin(owner next: String) -> Ticket {
        if next != owner { reset(); owner = next }
        return Ticket(owner: next, generation: generation)
    }

    /// The fetch came back. Ignored when the session moved on meanwhile; a failure (nil) clears the list.
    @discardableResult
    mutating func finish(_ ticket: Ticket, _ result: [Item]?) -> Bool {
        guard ticket.owner == owner, ticket.generation == generation else { return false }
        items = result ?? []
        loaded = true
        failed = result == nil
        return true
    }

    mutating func remove(where match: (Item) -> Bool) { items.removeAll(where: match) }

    /// Sign-out, sign-in or an identity change: nothing of the old list survives, and every fetch in flight is void.
    mutating func reset() {
        owner = nil
        items = []
        loaded = false
        failed = false
        generation += 1
    }
}
