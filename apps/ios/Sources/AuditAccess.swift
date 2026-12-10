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
    /// What a failed audit read means for the screen, decided in this order: a 401/403 from a request
    /// whose access epoch is still current denies, whichever load (reload, next page, quiet refresh,
    /// open entry) it came from and even when a newer load has started since. Only then is the load
    /// asked about: an ordinary error from a load that is no longer the one on screen, or from an
    /// ended epoch, is dropped; one from the current load is the caller's to handle.
    enum FailureRoute: Equatable { case denied, stale, ordinary }

    var logs: [Log] = []
    var total: Int?
    var reachedEnd = false
    /// Set when the first page came off the disk rather than the server.
    var cachedFrom: Date?
    var error: String?
    /// The server refused this reader (401/403). Nothing of the log is kept in memory or on disk.
    var denied = false
    /// A reload is fetching the first page. Only the newest reload clears it, and it does on every
    /// outcome (see `reloadSettled`).
    var loading = false

    /// The full-screen spinner: a reload in flight with nothing on screen yet. Once the newest reload
    /// has settled, a denied list shows the no-access state instead.
    var showsSpinner: Bool { loading && logs.isEmpty }

    mutating func reloadStarted() {
        loading = true
        error = nil
    }

    /// Ends a reload. An older reload finishing must not hide the newer one's spinner, so only the
    /// newest settles `loading`. It settles on every outcome: success, an ordinary error, an answer
    /// from an epoch a refusal has ended, and a refusal. Otherwise a revoked screen could keep its
    /// spinner over the no-access state, and the quiet refresh (which waits for `loading`) would stop.
    mutating func reloadSettled(isNewest: Bool) {
        if isNewest { loading = false }
    }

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

    /// Routes a failed read (see `FailureRoute`). `sameLoad`: the request belongs to the load on
    /// screen (the view's generation has not moved on since it was sent).
    mutating func failed(_ failure: Error, epoch: Int, sameLoad: Bool) -> FailureRoute {
        guard AuditAccess.isCurrent(epoch) else { return .stale }
        if AuditAccess.isDenied(failure) { deny(); return .denied }
        return sameLoad ? .ordinary : .stale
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
        _ = failed(failure, epoch: epoch, sameLoad: true)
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
