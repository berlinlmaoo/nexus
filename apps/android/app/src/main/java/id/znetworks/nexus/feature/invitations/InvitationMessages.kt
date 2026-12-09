package id.znetworks.nexus.feature.invitations

import android.content.res.Resources
import id.znetworks.nexus.R

internal fun InviteResult.inviteMessage(res: Resources, typed: String): String {
    val message = when {
        pending && emailFailed -> R.string.wm_pending_no_email
        pending -> R.string.wm_pending_sent
        emailFailed -> R.string.wm_added_no_email
        else -> R.string.wm_invited
    }
    return res.getString(message, email(typed))
}
