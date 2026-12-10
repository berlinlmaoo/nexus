import Foundation

/// Who may read the audit log is the server's call: only admins of the company workspace (PR #5,
/// Dec 2026); every other admin now gets 403. A refusal is not an outage. A copy kept from when the
/// log could still be read must not be shown as if the reader still had it, and must not stay on the
/// disk either. A failure where nobody answered still shows that copy, as before.
///
/// Access is counted in epochs. Every audit request notes the epoch it started in; a 401/403 from any
/// of them (list, next page, quiet refresh, an open entry) ends that epoch and removes the copy on
/// disk. An answer from a request that started before the refusal, success or failure, then belongs
/// to an epoch that is over: it may neither change the screen nor write the cache. Only a request
/// started after the refusal can bring the log back, and it does when the server allows it again.
enum AuditAccess {
    /// Where the unfiltered first page of the log is kept for offline.
    static let cacheKey = "audit-first-page"

    private static let lock = NSLock()
    private static var current = 0

    /// The epoch a request starts in. Read it before sending, pass it along with the answer.
    static var epoch: Int {
        lock.lock(); defer { lock.unlock() }
        return current
    }

    /// The request that started in `epoch` may still act on its answer.
    static func isCurrent(_ epoch: Int) -> Bool {
        lock.lock(); defer { lock.unlock() }
        return epoch == current
    }

    /// Writes the first page to disk, only while `epoch` is current. Checked and written under the
    /// same lock `revoke` takes, so a write can never land after the copy was removed.
    static func saveIfCurrent(_ epoch: Int, _ data: Data) {
        lock.lock(); defer { lock.unlock() }
        guard epoch == current else { return }
        ResponseCache.save(cacheKey, data)
    }

    /// Ends the current epoch and removes the first page kept on disk.
    static func revoke() {
        lock.lock(); defer { lock.unlock() }
        current += 1
        ResponseCache.remove(cacheKey)
    }

    /// 401 or 403: the server answered and said no.
    static func isDenied(_ error: Error) -> Bool {
        guard let api = error as? APIError else { return false }
        switch api {
        case .unauthorized: return true
        case .http(let code, _): return code == 401 || code == 403
        default: return false
        }
    }
}

/// The audit list as the screen shows it. Kept apart from the view so what an answer or a failure
/// does to it (and to the copy on disk) can be checked without a simulator. Every method takes the
/// epoch its request started in and ignores answers from an epoch that is over.
struct AuditPageState<Log> {
    var logs: [Log] = []
    var total: Int?
    var reachedEnd = false
    /// Set when the first page came off the disk rather than the server.
    var cachedFrom: Date?
    var error: String?
    /// The server refused this reader (401/403). Nothing of the log is kept in memory or on disk.
    var denied = false

    /// A first page from the server. False, and nothing changes, when the request is from an epoch
    /// that a refusal has ended.
    @discardableResult
    mutating func loaded(_ logs: [Log], total: Int?, reachedEnd: Bool, epoch: Int) -> Bool {
        guard AuditAccess.isCurrent(epoch) else { return false }
        self.logs = logs
        self.total = total
        self.reachedEnd = reachedEnd
        cachedFrom = nil
        error = nil
        denied = false
        return true
    }

    /// The reload failed. Denied: drop everything and say so. Otherwise the copy on disk when this
    /// list is the cacheable one (read only now, never after a refusal), else the error.
    mutating func reloadFailed(_ failure: Error, epoch: Int, message: String,
                               cached: () -> (logs: [Log], total: Int?, savedAt: Date)?) {
        guard AuditAccess.isCurrent(epoch) else { return }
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

    /// A quiet refresh, a next page or an open entry failed. Denied: drop everything. Anything else
    /// leaves the list as it is; the next tick or a pull to refresh tries again.
    mutating func refreshFailed(_ failure: Error, epoch: Int) {
        guard AuditAccess.isCurrent(epoch), AuditAccess.isDenied(failure) else { return }
        deny()
    }

    /// Empties the list, ends the access epoch and removes the copy on disk.
    mutating func deny() {
        logs = []
        total = nil
        cachedFrom = nil
        error = nil
        reachedEnd = true
        denied = true
        AuditAccess.revoke()
    }
}
