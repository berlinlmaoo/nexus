package id.znetworks.nexus.feature.invitations

import id.znetworks.nexus.core.net.ApiClient
import id.znetworks.nexus.core.net.ApiClient.Companion.toJsonBody
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.Request

@Serializable
data class InvitationPerson(
    val id: String,
    val name: String? = null,
    val email: String? = null,
    val avatar: String? = null,
) {
    val displayName: String get() = name?.takeIf { it.isNotBlank() } ?: email ?: "—"
}

@Serializable
data class InviteResult(
    val status: String? = null,
    val member: InviteMember? = null,
    val invitation: SentInvitation? = null,
    val emailSent: Boolean? = null,
) {
    val pending: Boolean get() = status == "pending"
    val emailFailed: Boolean get() = emailSent == false

    fun email(typed: String): String =
        (if (pending) invitation?.invitee?.email else member?.email) ?: typed.trim()
}

@Serializable data class InviteMember(val email: String? = null)
@Serializable data class SentInvitation(val id: String, val version: Int, val invitee: InvitationPerson)

@Serializable
data class WorkspaceInvitation(
    val id: String,
    val version: Int,
    val workspaceId: String,
    val workspaceName: String,
    val role: String,
    val suggestAbsorbPersonalWorkspace: Boolean = false,
    val inviter: InvitationPerson,
    val expiresAt: String,
)

@Serializable
data class PendingWorkspaceInvitation(
    val id: String,
    val version: Int,
    val role: String,
    val attendanceRole: String = "NONE",
    val invitee: InvitationPerson,
    val inviter: InvitationPerson,
    val expiresAt: String,
    val expired: Boolean = false,
)

@Serializable data class PersonalWorkspace(val id: String, val name: String)
@Serializable data class JoinEligibility(val personalWorkspace: PersonalWorkspace? = null)
@Serializable data class MyInvitations(val invitations: List<WorkspaceInvitation>)
@Serializable data class PendingInvitations(val invitations: List<PendingWorkspaceInvitation>)
@Serializable
data class AcceptedInvitation(
    val workspaceId: String,
    val workspaceName: String,
    val absorbed: List<String> = emptyList(),
    val kept: List<String> = emptyList(),
)
@Serializable private data class AcceptInvitationBody(val version: Int, val absorbPersonalWorkspace: Boolean)

class InvitationsApi(private val api: ApiClient) {
    private val inbox = "/api/workspaces/invitations"
    private val members = "/api/workspaces/members"

    suspend fun mine() = api.get(inbox, MyInvitations.serializer()).invitations

    suspend fun eligibility() = api.get("/api/workspaces/join", JoinEligibility.serializer())

    suspend fun accept(id: String, version: Int, absorb: Boolean) = api.send(
        Request.Builder().url(actionUrl(id, "accept"))
            .post(api.json.encodeToString(AcceptInvitationBody.serializer(), AcceptInvitationBody(version, absorb)).toJsonBody())
            .build(),
        AcceptedInvitation.serializer(),
    )

    suspend fun decline(id: String, version: Int) {
        val body = buildJsonObject { put("version", version) }
        api.send(
            Request.Builder().url(actionUrl(id, "decline")).post(body.toString().toJsonBody()).build(),
            JsonObject.serializer(),
        )
    }

    suspend fun pending(workspaceId: String): List<PendingWorkspaceInvitation> {
        val url = api.url("$members/invitations").newBuilder().addQueryParameter("workspaceId", workspaceId).build()
        return api.send(Request.Builder().url(url).get().build(), PendingInvitations.serializer()).invitations
    }

    suspend fun cancel(id: String, version: Int) {
        val url = api.url("$members/invitations").newBuilder().addPathSegment(id)
            .addQueryParameter("version", version.toString()).build()
        api.send(Request.Builder().url(url).delete().build(), JsonObject.serializer())
    }

    suspend fun invite(
        email: String,
        role: String,
        workspaceId: String,
        absorb: Boolean = false,
        attendanceRole: String? = null,
    ): InviteResult {
        val body = buildJsonObject {
            put("email", email.trim())
            put("role", role)
            put("workspaceId", workspaceId)
            attendanceRole?.let { put("attendanceRole", it) }
            if (absorb) put("absorbPersonalWorkspace", true)
        }
        return api.postJson(members, body, JsonObject.serializer(), InviteResult.serializer())
    }

    private fun actionUrl(id: String, action: String) =
        api.url(inbox).newBuilder().addPathSegment(id).addPathSegment(action).build()
}
