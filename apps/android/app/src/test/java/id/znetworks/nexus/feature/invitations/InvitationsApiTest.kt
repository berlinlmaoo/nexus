package id.znetworks.nexus.feature.invitations

import id.znetworks.nexus.core.net.ApiClient
import id.znetworks.nexus.core.net.ApiError
import id.znetworks.nexus.core.net.ClientIdentity
import id.znetworks.nexus.core.session.Session
import id.znetworks.nexus.feature.admin.TeamsApi
import kotlinx.coroutines.test.runTest
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class InvitationsApiTest {
    private fun client(server: MockWebServer) = ApiClient(server.url("/"), ClientIdentity("0.1.7", 14, 34),
        sessionProvider = { Session("token", "cookie", "user") }, mayCarrySession = { true })

    private fun MockWebServer.respond(body: String, status: Int = 200) =
        enqueue(MockResponse.Builder().code(status).body(body).build())

    @Test fun recipientCanAcceptWithOrWithoutOneNamedWorkspaceDeletion() = runTest {
        MockWebServer().use { server ->
            server.start()
            val api = InvitationsApi(client(server))
            server.respond("""{"invitations":[{"id":"i","version":7,"workspaceId":"w","workspaceName":"Team","role":"STAFF","suggestAbsorbPersonalWorkspace":true,"deletableWorkspaces":[{"id":"p","name":"Personal"},{"id":"q","name":"Studio"}],"inviter":{"id":"u"},"expiresAt":"2026-12-23T00:00:00Z"}]}""")
            val invitation = api.mine().single()
            assertTrue(invitation.suggestAbsorbPersonalWorkspace)
            assertEquals(7, invitation.version)
            assertEquals("/api/workspaces/invitations", server.takeRequest().target)

            val personal = invitation.deletableWorkspaces.first()
            assertEquals(InvitationWorkspace("p", "Personal"), personal)

            server.respond("""{"status":"accepted","workspaceId":"w","workspaceName":"Team","deletedWorkspace":null}""")
            assertNull(api.accept(invitation.id, invitation.version).deletedWorkspace)
            val accept = server.takeRequest()
            assertEquals("POST", accept.method)
            assertEquals("/api/workspaces/invitations/i/accept", accept.target)
            assertEquals("""{"version":7}""", accept.body?.utf8())

            server.respond("""{"status":"accepted","workspaceId":"w","workspaceName":"Team","deletedWorkspace":{"id":"p","name":"Personal"}}""")
            assertEquals(personal, api.accept(invitation.id, invitation.version, personal.id).deletedWorkspace)
            assertEquals("""{"version":7,"deleteWorkspaceId":"p"}""", server.takeRequest().body?.utf8())

            server.respond("""{"status":"declined"}""")
            api.decline(invitation.id, invitation.version)
            val decline = server.takeRequest()
            assertEquals("POST", decline.method)
            assertEquals("/api/workspaces/invitations/i/decline", decline.target)
            assertEquals("""{"version":7}""", decline.body?.utf8())
        }
    }

    @Test fun adminCanReadExpiredInvitesRefreshRoleAndCancel() = runTest {
        MockWebServer().use { server ->
            server.start()
            val api = InvitationsApi(client(server))
            server.respond("""{"invitations":[{"id":"i","version":3,"role":"MANAGER","attendanceRole":"SUPERVISOR","expired":true,"invitee":{"id":"x","email":"x@example.test"},"inviter":{"id":"u"},"expiresAt":"2026-12-01T00:00:00Z"}]}""")
            val invitation = api.pending("w+1").single()
            assertTrue(invitation.expired)
            assertEquals("/api/workspaces/members/invitations?workspaceId=w%2B1", server.takeRequest().target)

            server.respond("""{"status":"pending","member":null}""", 201)
            val refreshed = api.invite(" x@example.test ", invitation.role, "w+1", attendanceRole = invitation.attendanceRole)
            assertTrue(refreshed.pending)
            assertFalse(refreshed.emailFailed)
            val refresh = server.takeRequest()
            assertEquals("/api/workspaces/members", refresh.target)
            assertEquals("""{"email":"x@example.test","role":"MANAGER","workspaceId":"w+1","attendanceRole":"SUPERVISOR"}""", refresh.body?.utf8())

            server.respond("""{"status":"cancelled"}""")
            api.cancel(invitation.id, invitation.version)
            val cancel = server.takeRequest()
            assertEquals("DELETE", cancel.method)
            assertEquals("/api/workspaces/members/invitations/i?version=3", cancel.target)
        }
    }

    @Test fun staleDecisionReturnsConflictWithoutRetrying() = runTest {
        MockWebServer().use { server ->
            server.start()
            val api = InvitationsApi(client(server))
            server.respond("""{"code":"INVITATION_CHANGED","status":"changed","version":8}""", 409)
            val error = runCatching { api.accept("i", 7) }.exceptionOrNull() as ApiError.Http
            assertTrue(error.invitationChanged)
            assertEquals(1, server.requestCount)
        }
    }

    @Test fun deletionRefusalsKeepTheInvitationActionSeparateFromVersionConflicts() = runTest {
        MockWebServer().use { server ->
            server.start()
            val api = InvitationsApi(client(server))
            val refusals = mapOf(
                "INVALID_DELETE_WORKSPACE_ID" to 400,
                "DELETE_WORKSPACE_ID_REQUIRED" to 400,
                "DELETE_WORKSPACE_NOT_ELIGIBLE" to 409,
            )
            refusals.forEach { (code, status) ->
                server.respond("""{"error":"This workspace cannot be deleted","code":"$code"}""", status)
                val error = runCatching { api.accept("i", 7, "p") }.exceptionOrNull() as ApiError.Http
                assertTrue(error.invitationDeletionRefused)
                assertFalse(error.invitationChanged)
                assertEquals("This workspace cannot be deleted", error.serverMessage)
            }
            assertEquals(refusals.size, server.requestCount)
        }
    }

    @Test fun teamAddRetainsMixedResultsAndStructuredRefusal() = runTest {
        MockWebServer().use { server ->
            server.start()
            val api = TeamsApi(client(server))
            server.respond("""{"added":1,"members":[{"id":"member","name":"Member"}],"invited":[{"id":"invitee","name":"Invitee","invitationId":"i","expiresAt":"2026-12-23T00:00:00Z"}]}""", 201)
            val result = api.addMember("t", "user")
            assertEquals(1, result.added)
            assertEquals("member", result.members.single().id)
            assertEquals("Invitee", result.invited.single().displayName)
            assertEquals("""{"action":"add-member","teamId":"t","userId":"user"}""", server.takeRequest().body?.utf8())

            server.respond("""{"error":"This person must join first","code":"NOT_WORKSPACE_MEMBER","userIds":["user"]}""", 403)
            val refusal = runCatching { api.addMember("t", "user") }.exceptionOrNull() as ApiError.Http
            assertEquals(403, refusal.status)
            assertEquals("NOT_WORKSPACE_MEMBER", refusal.code)
            assertEquals("This person must join first", refusal.serverMessage)
        }
    }
}
