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

// Every answer names the version that was shown; deleteWorkspaceId only when the person ticked one.
let body = WorkspaceInvitationRules.acceptBody(version: 2, deleteWorkspaceId: "ws-mine")
check(body["version"] as? Int == 2 && body["deleteWorkspaceId"] as? String == "ws-mine" && body["absorbPersonalWorkspace"] == nil)
check(WorkspaceInvitationRules.acceptBody(version: 5, deleteWorkspaceId: nil).keys.sorted() == ["version"])
check(WorkspaceInvitationRules.acceptBody(version: 5, deleteWorkspaceId: "").keys.sorted() == ["version"])
check(WorkspaceInvitationRules.cancelQuery(version: 4) == "?version=4")

// deletableWorkspaces: empty, one, many.
let one = [NamedWorkspace(id: "w1", name: "Mine")]
let many = [NamedWorkspace(id: "w1", name: "A"), NamedWorkspace(id: "w2", name: "B")]
check(WorkspaceInvitationRules.deleteChoice(nil) == .none)
check(WorkspaceInvitationRules.deleteChoice([]) == .none)
check(WorkspaceInvitationRules.deleteChoice(one) == .one)
check(WorkspaceInvitationRules.deleteChoice(many) == .many)
// Pre-ticked only when suggested AND exactly one is offered.
check(WorkspaceInvitationRules.initialDeleteChoice(suggested: true, deletable: one) == "w1")
check(WorkspaceInvitationRules.initialDeleteChoice(suggested: false, deletable: one) == nil)
check(WorkspaceInvitationRules.initialDeleteChoice(suggested: nil, deletable: one) == nil)
check(WorkspaceInvitationRules.initialDeleteChoice(suggested: true, deletable: many) == nil)
check(WorkspaceInvitationRules.initialDeleteChoice(suggested: true, deletable: []) == nil)
// Only an offered id is ever sent.
check(WorkspaceInvitationRules.chosenDeleteId("w2", deletable: many) == "w2")
check(WorkspaceInvitationRules.chosenDeleteId("w9", deletable: many) == nil)
check(WorkspaceInvitationRules.chosenDeleteId(nil, deletable: many) == nil)
check(WorkspaceInvitationRules.chosenDeleteId("w1", deletable: nil) == nil)

// 409 DELETE_WORKSPACE_NOT_ELIGIBLE (and the 400 id errors) keep the invitation on screen; other refusals reload it.
let notEligible = InvitationRefusal.from(status: 409, data: json(#"{"error":"That workspace isn't empty.","code":"DELETE_WORKSPACE_NOT_ELIGIBLE","reason":"not-empty"}"#))
check(notEligible == .deleteNotEligible && notEligible.keepsInvitation)
check(InvitationRefusal.from(status: 400, data: json(#"{"code":"INVALID_DELETE_WORKSPACE_ID"}"#)) == .deleteIdInvalid)
check(InvitationRefusal.from(status: 400, data: json(#"{"code":"DELETE_WORKSPACE_ID_REQUIRED"}"#)).keepsInvitation)
check(!InvitationRefusal.changed.keepsInvitation && !InvitationRefusal.expired.keepsInvitation && !InvitationRefusal.answered("cancelled").keepsInvitation)

// Re-invite keeps the saved attendance role (the server saves NONE when it is absent).
let re = WorkspaceInvitationRules.reinviteBody(email: "s@x.id", role: "MANAGER", attendanceRole: "STAFF", workspaceId: "w")
check(re["attendanceRole"] as? String == "STAFF" && re["role"] as? String == "MANAGER" && re["email"] as? String == "s@x.id" && re["workspaceId"] as? String == "w")
check(WorkspaceInvitationRules.reinviteBody(email: "s@x.id", role: "STAFF", attendanceRole: nil, workspaceId: "w")["attendanceRole"] == nil)

// Logout, then another account: no old invitations are shown.
var list = InvitationListState<String>()
let a1 = list.begin(owner: "user-a")
check(list.finish(a1, ["Z Networks (from Rani)"]))
check(list.visible(for: "user-a") == ["Z Networks (from Rani)"])
check(list.visible(for: "user-b").isEmpty)          // another account sees nothing, even before its own fetch
list.reset()                                          // sign-out
check(list.visible(for: "user-a").isEmpty && !list.loaded)
let b1 = list.begin(owner: "user-b")
check(list.visible(for: "user-b").isEmpty)          // nothing of user-a while user-b's fetch runs
check(!list.finish(a1, ["late answer for user-a"])) // a response from the old session is dropped
check(list.visible(for: "user-b").isEmpty)
check(list.finish(b1, ["Kopi Senja"]) && list.visible(for: "user-b") == ["Kopi Senja"])
// Switching account without a reset first: the old list is cleared on the first fetch of the new one.
let c1 = list.begin(owner: "user-c")
check(list.visible(for: "user-c").isEmpty && list.visible(for: "user-b").isEmpty)
// A failed fetch clears the list instead of keeping the old one.
check(list.finish(c1, ["one"]))
let c2 = list.begin(owner: "user-c")
check(list.finish(c2, nil) && list.visible(for: "user-c").isEmpty && list.loaded)
check(list.failed)                                   // the screen shows an error with Try again, not "no invitations"
let c2b = list.begin(owner: "user-c")
check(list.finish(c2b, []) && !list.failed)          // a retry that loads clears the error
let c2c = list.begin(owner: "user-c")
check(list.finish(c2c, nil) && list.failed)
list.reset()
check(!list.failed)                                  // sign-out forgets the failure too
// A fetch overtaken by a reset (sign-out during the request) is dropped.
let c3 = list.begin(owner: "user-c")
list.reset()
check(!list.finish(c3, ["stale"]) && list.visible(for: "user-c").isEmpty)

check(WorkspaceInvitationRules.isPending("pending"))
check(!WorkspaceInvitationRules.isPending("member"))
check(!WorkspaceInvitationRules.isPending(nil))

// Decoding the server's shapes.
let mine = try! JSONDecoder().decode(MyWorkspaceInvitations.self, from: json(#"{"invitations":[{"id":"i1","version":2,"workspaceId":"w","workspaceName":"Z Networks","role":"STAFF","attendanceRole":"STAFF","status":"PENDING","suggestAbsorbPersonalWorkspace":true,"inviter":{"id":"u","name":"Rani","avatar":null},"createdAt":"2026-12-09T00:00:00.000Z","expiresAt":"2026-12-23T00:00:00.000Z"}]}"#))
check(mine.invitations.first?.version == 2 && mine.invitations.first?.suggestAbsorbPersonalWorkspace == true)
check(mine.invitations.first?.deletableWorkspaces == nil) // an older server: nothing is offered
let admin = try! JSONDecoder().decode(WorkspaceInvitationList.self, from: json(#"{"workspaceId":"w","invitations":[{"id":"a","version":3,"status":"PENDING","expired":true,"role":"MANAGER","attendanceRole":"STAFF","invitee":{"id":"u5","name":" ","email":"s@x.id","avatar":null},"inviter":{"id":"u1","name":"B","avatar":null},"createdAt":"x","expiresAt":"y"}]}"#))
check(admin.invitations.first?.inviteeName == "s@x.id" && admin.invitations.first?.expired == true)
let team = try! JSONDecoder().decode(TeamAddMemberResponse.self, from: json(#"{"added":0,"members":[],"invited":[{"id":"u","name":"Rani","email":"r@x.id","avatar":null,"invitationId":"i","expiresAt":"z"},{"id":"v","name":null,"email":"c@x.id"}]}"#))
check(team.invitedNames == ["Rani", "c@x.id"])
check(try! JSONDecoder().decode(TeamAddMemberResponse.self, from: json(#"{"success":true}"#)).invitedNames.isEmpty)
let accepted = try! JSONDecoder().decode(AcceptedWorkspaceInvitation.self, from: json(#"{"status":"accepted","workspaceId":"w","workspaceName":"Z","member":{},"deletedWorkspace":{"id":"w1","name":"Mine"},"joinedPrimaryTeam":false}"#))
check(accepted.deletedWorkspace?.name == "Mine" && accepted.workspaceName == "Z")
let acceptedKeep = try! JSONDecoder().decode(AcceptedWorkspaceInvitation.self, from: json(#"{"status":"accepted","workspaceId":"w","workspaceName":"Z","deletedWorkspace":null}"#))
check(acceptedKeep.deletedWorkspace == nil)
let withDeletable = try! JSONDecoder().decode(MyWorkspaceInvitations.self, from: json(#"{"invitations":[{"id":"i1","version":1,"workspaceId":"w","workspaceName":"Z","role":"STAFF","status":"PENDING","suggestAbsorbPersonalWorkspace":true,"deletableWorkspaces":[{"id":"w1","name":"Mine"}],"inviter":{"id":"u","name":null,"avatar":null}}]}"#))
check(withDeletable.invitations.first?.deletableWorkspaces == [NamedWorkspace(id: "w1", name: "Mine")])

print("Workspace invitations: \(count) checks passed")
