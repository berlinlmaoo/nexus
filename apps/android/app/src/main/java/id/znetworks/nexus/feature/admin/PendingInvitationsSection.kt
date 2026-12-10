package id.znetworks.nexus.feature.admin

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import id.znetworks.nexus.R
import id.znetworks.nexus.core.net.ApiError
import id.znetworks.nexus.feature.invitations.PendingWorkspaceInvitation
import id.znetworks.nexus.feature.invitations.invitationExpiry
import id.znetworks.nexus.feature.invitations.invitationMessage
import id.znetworks.nexus.feature.invitations.inviteMessage
import id.znetworks.nexus.feature.invitations.invitationsApi
import id.znetworks.nexus.ui.components.Avatar
import id.znetworks.nexus.ui.components.ConfirmDialog
import id.znetworks.nexus.ui.components.PendingConfirm
import id.znetworks.nexus.ui.components.describe
import id.znetworks.nexus.ui.theme.Nx
import kotlinx.coroutines.launch

@Composable
internal fun PendingInvitationsSection(workspaceId: String, assignableRoles: List<String>, rosterRevision: Int) {
    val api = invitationsApi()
    val scope = rememberCoroutineScope()
    val res = LocalContext.current.resources
    val c = Nx.colors
    var rows by remember(workspaceId) { mutableStateOf<List<PendingWorkspaceInvitation>?>(null) }
    var revision by remember(workspaceId) { mutableIntStateOf(0) }
    var loading by remember(workspaceId) { mutableStateOf(true) }
    var busy by remember(workspaceId) { mutableStateOf(false) }
    var problem by remember(workspaceId) { mutableStateOf<String?>(null) }
    var notice by remember(workspaceId) { mutableStateOf<Pair<String, Boolean>?>(null) }

    LaunchedEffect(workspaceId, rosterRevision, revision) {
        loading = true
        try {
            rows = api.pending(workspaceId)
            problem = null
        } catch (e: ApiError) {
            rows = null
            if (e !is ApiError.Http || e.status != 404) problem = e.describe(res)
        } finally {
            loading = false
        }
    }

    fun update(work: suspend () -> Pair<String, Boolean>) {
        if (busy || loading) return
        busy = true
        notice = null
        scope.launch {
            try {
                notice = work()
                loading = true
                revision++
            } catch (e: ApiError) {
                notice = e.invitationMessage(res) to true
                if (e is ApiError.Http && e.status in setOf(403, 404, 409, 410)) {
                    rows = null
                    loading = true
                    revision++
                }
            } finally {
                busy = false
            }
        }
    }

    val pending = rows
    if (pending == null && problem == null && notice == null) return

    HorizontalDivider(color = c.border)
    Text(stringResource(R.string.wi_pending_title), fontSize = 15.sp, fontWeight = FontWeight.Bold, color = c.foreground)
    problem?.let {
        Text(it, color = c.dangerText)
        TextButton(onClick = { revision++ }) { Text(stringResource(R.string.try_again)) }
    }
    notice?.let { (message, failed) ->
        Text(message, fontSize = 12.sp, color = if (failed) c.dangerText else c.success)
    }

    if (pending?.isEmpty() == true) Text(stringResource(R.string.wi_empty), fontSize = 12.sp, color = c.mutedFg)
    pending?.forEach { inv ->
        key(inv.id, inv.version) {
            var menu by remember { mutableStateOf(false) }
            var ask by remember { mutableStateOf<PendingConfirm?>(null) }
            val email = inv.invitee.email
            val cancelLabel = stringResource(R.string.wi_cancel)
            val cancelQuestion = stringResource(R.string.wi_cancel_question, inv.invitee.displayName)
            ConfirmDialog(ask) { ask = null }

            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                Avatar(inv.invitee.displayName, inv.invitee.avatar, 36.dp)
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text(inv.invitee.displayName, fontWeight = FontWeight.SemiBold, color = c.foreground)
                    if (email != null && email != inv.invitee.displayName) Text(email, fontSize = 12.sp, color = c.mutedFg)
                    Text(stringResource(R.string.wi_role, Roles.label(inv.role)), fontSize = 12.sp, color = c.mutedFg)
                    Text(stringResource(R.string.wi_inviter, inv.inviter.displayName), fontSize = 12.sp, color = c.mutedFg)
                    Text(stringResource(if (inv.expired) R.string.wi_expired else R.string.wi_expires, invitationExpiry(inv.expiresAt)),
                        fontSize = 12.sp, color = if (inv.expired) c.dangerText else c.mutedFg)
                }
                if (inv.role in assignableRoles) Box {
                    IconButton(enabled = !busy && !loading, onClick = { menu = true }) {
                        Icon(Icons.Filled.MoreVert, stringResource(R.string.more), tint = c.mutedFg)
                    }
                    DropdownMenu(menu, onDismissRequest = { menu = false }) {
                        if (email != null) DropdownMenuItem(
                            text = { Text(stringResource(R.string.wi_reinvite)) },
                            onClick = {
                                menu = false
                                update {
                                    val result = api.invite(email, inv.role, workspaceId, attendanceRole = inv.attendanceRole)
                                    result.inviteMessage(res, email) to result.emailFailed
                                }
                            },
                        )
                        DropdownMenuItem(
                            text = { Text(cancelLabel, color = c.dangerText) },
                            onClick = {
                                menu = false
                                ask = PendingConfirm(cancelQuestion, null, cancelLabel) {
                                    update {
                                        api.cancel(inv.id, inv.version)
                                        rows = rows?.filterNot { it.id == inv.id }
                                        res.getString(R.string.wi_cancelled) to false
                                    }
                                }
                            },
                        )
                    }
                }
            }
        }
    }
}
