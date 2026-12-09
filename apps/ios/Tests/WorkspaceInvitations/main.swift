import Foundation

// swiftc Sources/WorkspaceInvitations.swift Tests/WorkspaceInvitations/main.swift (scripts/check-native-contracts.sh)
// The same cases as apps/web/src/lib/invitation-outcome.test.mjs.
var count = 0
func check(_ condition: Bool, _ line: Int = #line) { count += 1; if !condition { fatalError("Workspace invitation contract failed at line \(line)") } }
func json(_ s: String) -> Data { s.data(using: .utf8)! }

check(InvitationRefusal.from(status: 404, data: json(#"{"error":"Invitation not found"}"#)) == .gone)
check(InvitationRefusal.from(status: 410, data: json(#"{"error":"expired"}"#)) == .expired)
check(InvitationRefusal.from(status: 400, data: json(#"{"error":"x","code":"VERSION_REQUIRED"}"#)) == .versionRequired)
check(InvitationRefusal.from(status: 409, data: json(#"{"error":"x","code":"INVITATION_CHANGED","status":"changed","version":3}"#)) == .changed)
check(InvitationRefusal.from(status: 409, data: json(#"{"error":"x","status":"accepted"}"#)) == .answered("accepted"))
check(InvitationRefusal.from(status: 409, data: json(#"{"error":"x","status":"declined"}"#)) == .answered("declined"))
check(InvitationRefusal.from(status: 409, data: json(#"{"error":"x","status":"cancelled"}"#)) == .answered("cancelled"))
check(InvitationRefusal.from(status: 409, data: json(#"{"error":"This invitation is no longer valid. Ask for a new one."}"#)) == .invalid)
check(InvitationRefusal.from(status: 409, data: Data()) == .invalid)
check(InvitationRefusal.from(status: 403, data: json(#"{"error":"x","code":"NOT_WORKSPACE_MEMBER","userIds":["u"]}"#)) == .notWorkspaceMember)
check(InvitationRefusal.from(status: 403, data: json(#"{"error":"x"}"#)) == .other)
check(InvitationRefusal.from(status: 500, data: json("oops")) == .other)

// Every answer names the version that was shown.
let body = WorkspaceInvitationRules.acceptBody(version: 2, absorbOffered: true, absorbChecked: true)
check(body["version"] as? Int == 2 && body["absorbPersonalWorkspace"] as? Bool == true)
check(WorkspaceInvitationRules.acceptBody(version: 2, absorbOffered: false, absorbChecked: true)["absorbPersonalWorkspace"] as? Bool == false)
check(WorkspaceInvitationRules.acceptBody(version: 5, absorbOffered: true, absorbChecked: false)["absorbPersonalWorkspace"] as? Bool == false)
check(WorkspaceInvitationRules.cancelQuery(version: 4) == "?version=4")

// The old workspace stays main unless it was left and nothing was kept.
check(WorkspaceInvitationRules.oldWorkspaceStaysMain(absorbAsked: false, kept: []))
check(WorkspaceInvitationRules.oldWorkspaceStaysMain(absorbAsked: true, kept: ["Mine"]))
check(!WorkspaceInvitationRules.oldWorkspaceStaysMain(absorbAsked: true, kept: []))
check(!WorkspaceInvitationRules.oldWorkspaceStaysMain(absorbAsked: true, kept: nil))
check(WorkspaceInvitationRules.isPending("pending"))
check(!WorkspaceInvitationRules.isPending("member"))
check(!WorkspaceInvitationRules.isPending(nil))

// Decoding the server's shapes.
let mine = try! JSONDecoder().decode(MyWorkspaceInvitations.self, from: json(#"{"invitations":[{"id":"i1","version":2,"workspaceId":"w","workspaceName":"Z Networks","role":"STAFF","attendanceRole":"STAFF","status":"PENDING","suggestAbsorbPersonalWorkspace":true,"inviter":{"id":"u","name":"Rani","avatar":null},"createdAt":"2026-12-09T00:00:00.000Z","expiresAt":"2026-12-23T00:00:00.000Z"}]}"#))
check(mine.invitations.first?.version == 2 && mine.invitations.first?.suggestAbsorbPersonalWorkspace == true)
let admin = try! JSONDecoder().decode(WorkspaceInvitationList.self, from: json(#"{"workspaceId":"w","invitations":[{"id":"a","version":3,"status":"PENDING","expired":true,"role":"MANAGER","attendanceRole":"STAFF","invitee":{"id":"u5","name":" ","email":"s@x.id","avatar":null},"inviter":{"id":"u1","name":"B","avatar":null},"createdAt":"x","expiresAt":"y"}]}"#))
check(admin.invitations.first?.inviteeName == "s@x.id" && admin.invitations.first?.expired == true)
let team = try! JSONDecoder().decode(TeamAddMemberResponse.self, from: json(#"{"added":0,"members":[],"invited":[{"id":"u","name":"Rani","email":"r@x.id","avatar":null,"invitationId":"i","expiresAt":"z"},{"id":"v","name":null,"email":"c@x.id"}]}"#))
check(team.invitedNames == ["Rani", "c@x.id"])
check(try! JSONDecoder().decode(TeamAddMemberResponse.self, from: json(#"{"success":true}"#)).invitedNames.isEmpty)
let accepted = try! JSONDecoder().decode(AcceptedWorkspaceInvitation.self, from: json(#"{"status":"accepted","workspaceId":"w","workspaceName":"Z","member":{},"absorbed":[],"kept":["Mine"]}"#))
check(accepted.kept == ["Mine"])

print("Workspace invitations: \(count) checks passed")
