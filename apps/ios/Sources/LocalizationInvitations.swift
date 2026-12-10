import Foundation

// ─────────────────────────────────────────────────────────────────────────────
// Indonesian for workspace invitations (owner, 9 Dec 2026; InvitationsView.swift, the Members card's Pending
// invitations, Control Room "Add", the team pickers). Wording follows the web's apps/web/src/lib/i18n/id-invitations.ts.
// Keys must not appear in any other Localization*.swift (scripts/check-localization.sh).
// ─────────────────────────────────────────────────────────────────────────────

extension AppLanguage {
    static let indonesianInvitations: [String: String] = [
        "%d workspace invitations are waiting for you.": "%d undangan workspace menunggu kamu.",
        "Accept": "Terima",
        "Cancel invitation": "Batalkan undangan",
        "Cancel the invitation to {name}?": "Batalkan undangan ke {name}?",
        "Couldn't add them": "Gagal menambahkan",
        "Couldn't answer the invitation": "Gagal menjawab undangan",
        "Couldn't cancel the invitation": "Gagal membatalkan undangan",
        "Couldn't send the invitation again": "Gagal mengirim ulang undangan",
        "Decline the invitation to {workspace}?": "Tolak undangan ke {workspace}?",
        "Decline": "Tolak",
        "Expires {date}": "Berlaku sampai {date}",
        "Invitation sent again to %@": "Undangan dikirim ulang ke %@",
        "Invitation sent to %@, they join after accepting.": "Undangan terkirim ke %@, dia bergabung setelah menerima.",
        "Invitation sent": "Undangan terkirim",
        "Invited by {name}": "Diundang oleh {name}",
        "Keep it": "Biarkan",
        "No pending invitations": "Tidak ada undangan",
        "Pending invitations": "Undangan tertunda",
        "Re-invite": "Undang lagi",
        "The invitation is saved. Ask them to open NEXUS to accept it.": "Undangannya tersimpan. Minta dia membuka NEXUS untuk menerimanya.",
        "The invitation to %@ is saved, but the email couldn't be sent. Ask them to open NEXUS to accept it.": "Undangan ke %@ tersimpan, tapi emailnya gagal terkirim. Minta dia membuka NEXUS untuk menerimanya.",
        "1 person hasn't accepted yet. They join after accepting.": "1 orang belum menerima. Dia bergabung setelah menerima.",
        "%d people haven't accepted yet. They join after accepting.": "%d orang belum menerima. Mereka bergabung setelah menerima.",
        "They won't be able to accept it any more. You can invite them again later.": "Undangan ini tidak bisa diterima lagi. Kamu bisa mengundangnya lagi nanti.",
        "This invitation doesn't exist any more.": "Undangan ini sudah tidak ada.",
        "This invitation has expired. Ask for a new one.": "Undangan ini sudah kedaluwarsa. Minta undangan baru.",
        "This invitation is no longer valid. Ask for a new one.": "Undangan ini sudah tidak berlaku. Minta undangan baru.",
        "This invitation was already accepted.": "Undangan ini sudah diterima.",
        "This invitation was already answered, cancelled or has expired.": "Undangan ini sudah dijawab, dibatalkan, atau kedaluwarsa.",
        "This invitation was already declined.": "Undangan ini sudah ditolak.",
        "This invitation was cancelled.": "Undangan ini sudah dibatalkan.",
        "This invitation was changed since you opened it. Check the new details and try again.": "Undangan ini sudah berubah sejak kamu buka. Cek detail terbarunya lalu coba lagi.",
        "When a workspace invites you, it shows up here.": "Kalau ada workspace yang mengundang kamu, undangannya muncul di sini.",
        "Workspace invitations": "Undangan workspace",
        "Workspaces that invited you. You join only when you accept.": "Workspace yang mengundang kamu. Kamu baru bergabung setelah menerima.",
        "You won't join. They can invite you again later.": "Kamu tidak akan bergabung. Mereka bisa mengundang kamu lagi nanti.",
        "You're invited to join {workspace}.": "Kamu diundang bergabung ke {workspace}.",
        "expires {date}": "berlaku sampai {date}",
        "{name} invited as Staff, joins after accepting": "{name} diundang sebagai Staff, bergabung setelah menerima",
        "{name} invited you as {role}.": "{name} mengundang kamu sebagai {role}.",
        "{name} is not in this workspace yet, so an invitation was sent. Add them to the team after they accept.": "{name} belum ada di workspace ini, jadi undangan dikirim. Tambahkan ke tim setelah dia menerima.",
        // The server's own sentences, shown as they come (teams add-member 403 NOT_WORKSPACE_MEMBER).
        "Only One Above All / BoD can invite people who are not in this workspace yet. They must accept before they can join a team.": "Hanya One Above All / BoD yang bisa mengundang orang yang belum ada di workspace ini. Mereka harus menerima dulu sebelum bisa masuk tim.",
        // Delete on accept (PR #8 round 4) and the landing after accept.
        "You joined {workspace}.": "Kamu sudah bergabung ke {workspace}.",
        "{name} was deleted.": "{name} sudah dihapus.",
        "Also delete my empty workspace “{name}”": "Sekalian hapus workspace kosong saya “{name}”",
        "Only this workspace, and only if nothing is in it. Your other workspaces stay.": "Hanya workspace ini, dan hanya kalau isinya kosong. Workspace kamu yang lain tetap ada.",
        "Also delete one of my empty workspaces": "Sekalian hapus salah satu workspace kosong saya",
        "Pick one, or keep them all. Only that workspace is deleted, and only if nothing is in it.": "Pilih satu, atau simpan semuanya. Hanya workspace itu yang dihapus, dan hanya kalau isinya kosong.",
        "Keep all my workspaces": "Simpan semua workspace saya",
        "Delete “{name}”": "Hapus “{name}”",
        "That workspace can't be deleted. Nothing changed; you can accept without deleting it.": "Workspace itu tidak bisa dihapus. Tidak ada yang berubah; kamu bisa menerima tanpa menghapusnya.",
        // Fills "Couldn't load %@" ("%@ tidak bisa dimuat"), hence the capital.
        "your invitations": "Undangan kamu",
    ]
}
