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
    /// The inviter's hint to leave an empty personal workspace; the invitee decides.
    let suggestAbsorbPersonalWorkspace: Bool?
    let inviter: Inviter
    let createdAt: String?
    let expiresAt: String?
}

struct MyWorkspaceInvitations: Decodable, Sendable {
    let invitations: [MyWorkspaceInvitation]
}

/// POST /api/workspaces/invitations/[id]/accept.
struct AcceptedWorkspaceInvitation: Decodable, Sendable {
    let status: String?
    let workspaceId: String?
    let workspaceName: String?
    let absorbed: [String]?
    let kept: [String]?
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
        return invitee.email ?? "—"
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
    case other

    static func from(status: Int, json: [String: Any]?) -> InvitationRefusal {
        let code = json?["code"] as? String
        switch status {
        case 404: return .gone
        case 410: return .expired
        case 400 where code == "VERSION_REQUIRED": return .versionRequired
        case 403 where code == "NOT_WORKSPACE_MEMBER": return .notWorkspaceMember
        case 409:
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
    /// Accept body: the version the person was shown, and their own absorb choice (only offered with a personal workspace).
    static func acceptBody(version: Int, absorbOffered: Bool, absorbChecked: Bool) -> [String: Any] {
        ["version": version, "absorbPersonalWorkspace": absorbOffered && absorbChecked]
    }

    /// After an accept: the server does not switch the active workspace. Unless the person left their personal
    /// workspace and nothing was kept, the old workspace stays the main one and they are told so.
    static func oldWorkspaceStaysMain(absorbAsked: Bool, kept: [String]?) -> Bool {
        !absorbAsked || !(kept ?? []).isEmpty
    }

    /// POST /api/workspaces/members: invited (pending) rather than joined.
    static func isPending(_ status: String?) -> Bool { status == "pending" }

    static func cancelQuery(version: Int) -> String { "?version=\(version)" }
}
