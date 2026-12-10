package id.znetworks.nexus.feature.invitations

import android.content.res.Resources
import id.znetworks.nexus.R
import id.znetworks.nexus.core.net.ApiError
import id.znetworks.nexus.ui.components.describe

internal val ApiError.invitationChanged: Boolean
    get() = this is ApiError.Http && status == 409 && code == "INVITATION_CHANGED"

internal val ApiError.invitationDeletionRefused: Boolean
    get() = this is ApiError.Http && when (status) {
        400 -> code == "INVALID_DELETE_WORKSPACE_ID" || code == "DELETE_WORKSPACE_ID_REQUIRED"
        409 -> code == "DELETE_WORKSPACE_NOT_ELIGIBLE"
        else -> false
    }

internal fun ApiError.invitationMessage(res: Resources): String = when {
    invitationChanged -> res.getString(R.string.wi_changed)
    invitationDeletionRefused -> (this as ApiError.Http).serverMessage
        ?: res.getString(R.string.wi_delete_refused)
    this is ApiError.Http && status == 409 -> res.getString(R.string.wi_already_answered)
    this is ApiError.Http && status == 400 && code == "VERSION_REQUIRED" -> res.getString(R.string.wi_version_required)
    this is ApiError.Http && status == 404 -> res.getString(R.string.wi_unavailable)
    this is ApiError.Http && status == 410 -> res.getString(R.string.wi_no_longer_valid)
    else -> describe(res)
}

internal fun InviteResult.inviteMessage(res: Resources, typed: String): String {
    val message = when {
        pending && emailFailed -> R.string.wm_pending_no_email
        pending -> R.string.wm_pending_sent
        emailFailed -> R.string.wm_added_no_email
        else -> R.string.wm_invited
    }
    return res.getString(message, email(typed))
}
