import Foundation

/// Who may read the audit log is the server's call: only admins of the company workspace (PR #5,
/// Dec 2026); every other admin now gets 403. A refusal is not an outage. A copy kept from when the
/// log could still be read must not be shown as if the reader still had it, and must not stay on the
/// disk either. A failure where nobody answered still shows that copy, as before.
enum AuditAccess {
    /// Where the unfiltered first page of the log is kept for offline.
    static let cacheKey = "audit-first-page"

    /// 401 or 403: the server answered and said no.
    static func isDenied(_ error: Error) -> Bool {
        guard let api = error as? APIError else { return false }
        switch api {
        case .unauthorized: return true
        case .http(let code, _): return code == 401 || code == 403
        default: return false
        }
    }

    /// Removes the first page kept on disk.
    static func forgetCache() {
        ResponseCache.remove(cacheKey)
    }
}

/// The audit list as the screen shows it. Kept apart from the view so what a failure does to it
/// (and to the copy on disk) can be checked without a simulator.
struct AuditPageState<Log> {
    var logs: [Log] = []
    var total: Int?
    var reachedEnd = false
    /// Set when the first page came off the disk rather than the server.
    var cachedFrom: Date?
    var error: String?
    /// The server refused this reader (401/403). Nothing of the log is kept in memory or on disk.
    var denied = false

    /// A first page from the server.
    mutating func loaded(_ logs: [Log], total: Int?, reachedEnd: Bool) {
        self.logs = logs
        self.total = total
        self.reachedEnd = reachedEnd
        cachedFrom = nil
        error = nil
        denied = false
    }

    /// The reload failed. Denied: drop everything and say so. Otherwise the copy on disk when this
    /// list is the cacheable one (read only now, never after a refusal), else the error.
    mutating func reloadFailed(_ failure: Error, message: String,
                               cached: () -> (logs: [Log], total: Int?, savedAt: Date)?) {
        if AuditAccess.isDenied(failure) { deny(); return }
        if let hit = cached() {
            logs = hit.logs
            total = hit.total
            cachedFrom = hit.savedAt
            reachedEnd = true
            error = nil
        } else {
            logs = []
            error = message
        }
    }

    /// A quiet refresh failed. Denied: drop everything. Anything else leaves the list as it is; the
    /// next tick or a pull to refresh tries again.
    mutating func refreshFailed(_ failure: Error) {
        if AuditAccess.isDenied(failure) { deny() }
    }

    /// Empties the list and the copy on disk.
    mutating func deny() {
        logs = []
        total = nil
        cachedFrom = nil
        error = nil
        reachedEnd = true
        denied = true
        AuditAccess.forgetCache()
    }
}
