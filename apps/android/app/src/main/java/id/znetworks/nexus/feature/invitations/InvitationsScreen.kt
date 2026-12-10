package id.znetworks.nexus.feature.invitations

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import id.znetworks.nexus.NexusApplication
import id.znetworks.nexus.R
import id.znetworks.nexus.core.i18n.AppDateFormats
import id.znetworks.nexus.core.net.ApiError
import id.znetworks.nexus.core.realtime.LiveRefresh
import id.znetworks.nexus.core.realtime.RealtimeEvents
import id.znetworks.nexus.feature.admin.Roles
import id.znetworks.nexus.ui.components.PageHeader
import id.znetworks.nexus.ui.components.describe
import id.znetworks.nexus.ui.theme.Nx
import java.time.Instant
import java.time.ZoneId
import java.time.format.FormatStyle
import kotlinx.coroutines.launch

@Composable
internal fun invitationsApi(): InvitationsApi {
    val api = (LocalContext.current.applicationContext as NexusApplication).container.api
    return remember(api) { InvitationsApi(api) }
}

internal fun invitationExpiry(raw: String): String = runCatching {
    Instant.parse(raw).atZone(ZoneId.systemDefault())
        .format(AppDateFormats.localizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT))
}.getOrDefault(raw)

@Composable
fun InvitationsEntry(onOpen: () -> Unit) {
    val api = invitationsApi()
    var count by remember { mutableStateOf(0) }
    LiveRefresh(Unit, liveMs = null, fallbackMs = 60_000, matches = { it.name == RealtimeEvents.NEW_NOTIFICATION },
        refreshOnResume = true, debounceMs = 300) {
        count = try { api.mine().size } catch (_: ApiError) { 0 }
    }
    if (count == 0) return
    val c = Nx.colors
    val shape = RoundedCornerShape(12.dp)
    Row(
        Modifier.fillMaxWidth().clip(shape).background(c.card).border(1.dp, c.border, shape)
            .clickable(onClick = onOpen).padding(14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(pluralStringResource(R.plurals.wi_entry, count, count), Modifier.weight(1f),
            color = c.foreground, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = c.mutedFg)
    }
}

private data class InvitationDecision(val invitation: WorkspaceInvitation, val accept: Boolean)

@Composable
fun InvitationsScreen(focusId: String?, onBack: () -> Unit, onAccepted: (AcceptedInvitation) -> Unit) {
    val api = invitationsApi()
    val res = LocalContext.current.resources
    val c = Nx.colors
    val scope = rememberCoroutineScope()
    var invitations by remember(focusId) { mutableStateOf<List<WorkspaceInvitation>?>(null) }
    var refresh by remember(focusId) { mutableStateOf(0) }
    var focus by remember(focusId) { mutableStateOf(focusId) }
    var error by remember { mutableStateOf<String?>(null) }
    var notice by remember { mutableStateOf<String?>(null) }
    var loading by remember { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    var decision by remember(focusId) { mutableStateOf<InvitationDecision?>(null) }

    LaunchedEffect(focusId, refresh) {
        loading = true
        try {
            invitations = api.mine()
        } catch (e: ApiError) {
            error = e.describe(res)
        } finally {
            loading = false
        }
    }
    BackHandler(enabled = busy) {}

    Column(Modifier.fillMaxSize().background(c.background)) {
        PageHeader(stringResource(R.string.wi_title), onBack = { if (!busy) onBack() })
        Column(
            Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            error?.let {
                Text(it, color = c.dangerText)
                TextButton(enabled = !busy && !loading, onClick = { error = null; refresh++ }) {
                    Text(stringResource(R.string.try_again))
                }
            }
            notice?.let { Text(it, color = c.foreground) }
            if (loading) CircularProgressIndicator()
            val rows = invitations
            if (rows != null && !loading) {
                if (focus != null && rows.none { it.id == focus }) Text(stringResource(R.string.wi_unavailable), color = c.mutedFg)
                else if (rows.isEmpty()) Text(stringResource(R.string.wi_empty), color = c.mutedFg)

                rows.sortedByDescending { it.id == focus }.forEach { inv ->
                    val shape = RoundedCornerShape(14.dp)
                    Column(
                        Modifier.fillMaxWidth().background(c.card, shape)
                            .border(1.dp, if (inv.id == focus) c.violetText else c.border, shape).padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(inv.workspaceName, color = c.foreground, fontSize = 16.sp, fontWeight = FontWeight.Bold)
                        Text(stringResource(R.string.wi_inviter, inv.inviter.displayName), color = c.mutedFg)
                        Text(stringResource(R.string.wi_role, Roles.label(inv.role)), color = c.mutedFg)
                        Text(stringResource(R.string.wi_expires, invitationExpiry(inv.expiresAt)), color = c.mutedFg)
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(enabled = !busy, onClick = { decision = InvitationDecision(inv, true) }) {
                                Text(stringResource(R.string.wi_accept))
                            }
                            TextButton(enabled = !busy, onClick = { decision = InvitationDecision(inv, false) }) {
                                Text(stringResource(R.string.wi_decline))
                            }
                        }
                    }
                }
            }
        }
    }

    decision?.let { choice ->
        val inv = choice.invitation
        val options = if (choice.accept) inv.deletableWorkspaces else emptyList()
        var deletionError by remember(inv.id, inv.version) { mutableStateOf<String?>(null) }
        var deleteWorkspaceId by rememberSaveable(inv.id, inv.version) {
            mutableStateOf(options.singleOrNull()?.id?.takeIf { inv.suggestAbsorbPersonalWorkspace })
        }
        AlertDialog(
            onDismissRequest = { if (!busy) decision = null },
            title = { Text(stringResource(if (choice.accept) R.string.wi_accept else R.string.wi_decline)) },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(stringResource(if (choice.accept) R.string.wi_accept_question else R.string.wi_decline_question, inv.workspaceName))
                    deletionError?.let { Text(it, color = c.dangerText) }
                    options.forEach { workspace ->
                        val selected = deleteWorkspaceId == workspace.id
                        Row(
                            Modifier.fillMaxWidth().toggleable(selected, enabled = !busy, role = Role.Checkbox) { checked ->
                                deleteWorkspaceId = if (checked) workspace.id else null
                            },
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Checkbox(selected, onCheckedChange = null, enabled = !busy)
                            Text(stringResource(R.string.wi_delete_choice, workspace.name))
                        }
                    }
                }
            },
            confirmButton = {
                val label = when {
                    !choice.accept -> R.string.wi_decline
                    deleteWorkspaceId != null -> R.string.wi_accept_and_delete
                    else -> R.string.wi_accept
                }
                TextButton(enabled = !busy, onClick = {
                    busy = true
                    error = null
                    notice = null
                    deletionError = null
                    val selectedWorkspace = deleteWorkspaceId
                    scope.launch {
                        try {
                            if (choice.accept) {
                                val result = api.accept(inv.id, inv.version, selectedWorkspace)
                                onAccepted(result)
                            } else {
                                api.decline(inv.id, inv.version)
                                invitations = invitations?.filterNot { it.id == inv.id }
                                if (focus == inv.id) focus = null
                                notice = res.getString(R.string.wi_declined, inv.workspaceName)
                                refresh++
                            }
                        } catch (e: ApiError) {
                            if (e.invitationDeletionRefused) {
                                deleteWorkspaceId = null
                                deletionError = e.invitationMessage(res)
                                return@launch
                            }
                            error = e.invitationMessage(res)
                            if (e is ApiError.Http && e.status in setOf(404, 409, 410)) {
                                invitations = null
                                loading = true
                                if (!e.invitationChanged && focus == inv.id) focus = null
                                refresh++
                            }
                        } finally {
                            busy = false
                            if (deletionError == null) decision = null
                        }
                    }
                }) { Text(stringResource(label)) }
            },
            dismissButton = {
                TextButton(enabled = !busy, onClick = { decision = null }) { Text(stringResource(R.string.cancel)) }
            },
        )
    }
}
