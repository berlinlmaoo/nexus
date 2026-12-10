// node --experimental-strip-types src/lib/invitation-outcome.test.mjs
import assert from "node:assert/strict";
import { acceptBody, chosenDeleteId, deleteChoiceKind, initialDeleteChoice, invitationPaths, invitationRefusal, invitedNames, isNotWorkspaceMember, isPendingInvite, joinedNotice, keepsInvitation, myInvitationsKey, visibleInvitations } from "./invitation-outcome.ts";

// Refusals branch on the HTTP status; only a 409 says more (PR #8 contract).
assert.equal(invitationRefusal(404, { error: "Invitation not found" }), "gone");
assert.equal(invitationRefusal(410, { error: "expired" }), "expired");
assert.equal(invitationRefusal(400, { error: "x", code: "VERSION_REQUIRED" }), "version-required");
assert.equal(invitationRefusal(409, { error: "x", code: "INVITATION_CHANGED", status: "changed", version: 3 }), "changed");
assert.equal(invitationRefusal(409, { error: "x", status: "accepted" }), "accepted");
assert.equal(invitationRefusal(409, { error: "x", status: "declined" }), "declined");
assert.equal(invitationRefusal(409, { error: "x", status: "cancelled" }), "cancelled");
assert.equal(invitationRefusal(409, { error: "This invitation is no longer valid. Ask for a new one." }), "invalid");
assert.equal(invitationRefusal(409, null), "invalid");
assert.equal(invitationRefusal(400, { error: "bad" }), null);
assert.equal(invitationRefusal(500, "oops"), null);

// Every answer names the version that was shown; cancel carries it in the query.
assert.equal(invitationPaths.accept("a/b"), "/api/workspaces/invitations/a%2Fb/accept");
assert.equal(invitationPaths.decline("inv1"), "/api/workspaces/invitations/inv1/decline");
assert.equal(invitationPaths.cancel("inv1", 4), "/api/workspaces/members/invitations/inv1?version=4");
assert.equal(invitationPaths.ofWorkspace("ws 1"), "/api/workspaces/members/invitations?workspaceId=ws%201");
assert.equal(invitationPaths.ofWorkspace(), "/api/workspaces/members/invitations");
// deleteWorkspaceId is sent only when the person ticked a workspace; never the old boolean.
assert.deepEqual(acceptBody(2, "ws-mine"), { version: 2, deleteWorkspaceId: "ws-mine" });
assert.deepEqual(acceptBody(2, null), { version: 2 });
assert.deepEqual(acceptBody(5, undefined), { version: 5 });
assert.equal("absorbPersonalWorkspace" in acceptBody(5, "x"), false);

// deletableWorkspaces: empty, one, many.
const one = [{ id: "w1", name: "Bagas's workspace" }];
const many = [{ id: "w1", name: "A" }, { id: "w2", name: "B" }];
assert.equal(deleteChoiceKind([]), "none");
assert.equal(deleteChoiceKind(undefined), "none"); // an older server sends no list: nothing is offered
assert.equal(deleteChoiceKind(one), "one");
assert.equal(deleteChoiceKind(many), "many");
// Pre-ticked only when suggested AND exactly one is offered.
assert.equal(initialDeleteChoice({ suggestAbsorbPersonalWorkspace: true, deletableWorkspaces: one }), "w1");
assert.equal(initialDeleteChoice({ suggestAbsorbPersonalWorkspace: false, deletableWorkspaces: one }), null);
assert.equal(initialDeleteChoice({ suggestAbsorbPersonalWorkspace: true, deletableWorkspaces: many }), null);
assert.equal(initialDeleteChoice({ suggestAbsorbPersonalWorkspace: true, deletableWorkspaces: [] }), null);
// Only an offered id is ever sent.
assert.equal(chosenDeleteId("w2", many), "w2");
assert.equal(chosenDeleteId("w9", many), null);
assert.equal(chosenDeleteId(null, many), null);
assert.equal(chosenDeleteId("w1", []), null);

// 409 DELETE_WORKSPACE_NOT_ELIGIBLE (and the 400 id errors) keep the invitation; other refusals reload it.
const notEligible = invitationRefusal(409, { error: "That workspace isn't empty.", code: "DELETE_WORKSPACE_NOT_ELIGIBLE", reason: "not-empty" });
assert.equal(notEligible, "delete-not-eligible");
assert.equal(keepsInvitation(notEligible), true);
assert.equal(invitationRefusal(400, { code: "INVALID_DELETE_WORKSPACE_ID" }), "delete-id-invalid");
assert.equal(invitationRefusal(400, { code: "DELETE_WORKSPACE_ID_REQUIRED" }), "delete-id-invalid");
assert.equal(keepsInvitation("changed"), false);
assert.equal(keepsInvitation("expired"), false);
assert.equal(keepsInvitation(null), false);

// After accept: "You joined {workspace}." plus "{name} was deleted." only when the server deleted one.
assert.deepEqual(joinedNotice({ workspaceName: "Z Networks", deletedWorkspace: { id: "w1", name: "Mine" } }), { joined: "Z Networks", deleted: "Mine" });
assert.deepEqual(joinedNotice({ workspaceName: "Z Networks", deletedWorkspace: null }), { joined: "Z Networks", deleted: null });
assert.deepEqual(joinedNotice({ workspaceName: "Z Networks" }), { joined: "Z Networks", deleted: null });

// Logout, then another account: the list is keyed by account, so the first account's cached list is never the
// second one's, and a failed load shows nothing instead of the old list.
assert.notDeepEqual(myInvitationsKey("user-a"), myInvitationsKey("user-b"));
assert.deepEqual(myInvitationsKey("user-a").slice(0, 2), ["nexus", "my-workspace-invitations"]);
assert.deepEqual(myInvitationsKey(null), ["nexus", "my-workspace-invitations", null]);
assert.deepEqual(visibleInvitations({ invitations: [{ id: "a" }] }, false), [{ id: "a" }]);
assert.deepEqual(visibleInvitations({ invitations: [{ id: "a" }] }, true), []);
assert.deepEqual(visibleInvitations(undefined, false), []);

// Invite responses: workspace members POST and the Control Room's workspace-memberships POST.
assert.equal(isPendingInvite({ status: "pending", member: null }), true);
assert.equal(isPendingInvite({ status: "pending", membership: null }), true);
assert.equal(isPendingInvite({ status: "member" }), false);
assert.equal(isPendingInvite({}), false); // an older server: joined directly
assert.equal(isPendingInvite(null), false);

// Teams add-member.
assert.deepEqual(invitedNames({ added: 0, invited: [{ name: "Rani", email: "r@x.id" }, { name: " ", email: "b@x.id" }, { name: null, email: "c@x.id" }] }), ["Rani", "b@x.id", "c@x.id"]);
assert.deepEqual(invitedNames({ added: 1 }), []);
assert.deepEqual(invitedNames(undefined), []);
assert.equal(isNotWorkspaceMember(403, { error: "x", code: "NOT_WORKSPACE_MEMBER", userIds: ["u"] }), true);
assert.equal(isNotWorkspaceMember(403, { error: "x" }), false);
assert.equal(isNotWorkspaceMember(400, { code: "NOT_WORKSPACE_MEMBER" }), false);

console.log("invitation-outcome: ok");
