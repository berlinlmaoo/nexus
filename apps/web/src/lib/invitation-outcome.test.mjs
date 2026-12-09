// node --experimental-strip-types src/lib/invitation-outcome.test.mjs
import assert from "node:assert/strict";
import { acceptBody, invitationPaths, invitationRefusal, invitedNames, isNotWorkspaceMember, isPendingInvite, oldWorkspaceStaysMain } from "./invitation-outcome.ts";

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
assert.deepEqual(acceptBody(2, true, true), { version: 2, absorbPersonalWorkspace: true });
// No personal workspace: the option is not offered, so it is never sent as true.
assert.deepEqual(acceptBody(2, false, true), { version: 2, absorbPersonalWorkspace: false });
assert.deepEqual(acceptBody(5, true, false), { version: 5, absorbPersonalWorkspace: false });

// The server does not switch workspaces: the old one stays main unless it was left and nothing was kept.
assert.equal(oldWorkspaceStaysMain(false, []), true);
assert.equal(oldWorkspaceStaysMain(true, ["Mine"]), true);
assert.equal(oldWorkspaceStaysMain(true, []), false);
assert.equal(oldWorkspaceStaysMain(true, undefined), false);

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
