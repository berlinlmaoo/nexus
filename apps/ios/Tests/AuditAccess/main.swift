import Foundation

// The audit log after the server starts refusing (PR #5: only company-workspace admins may read it).
// A 401/403 drops the list in memory AND the first page on disk and shows the no-access state; a
// failure where nobody answered still shows the copy on disk, as before. Answers from requests that
// started before a refusal (an older access epoch) change nothing and write nothing.

var count = 0
func check(_ condition: Bool, _ what: String) {
    count += 1
    if !condition { fatalError("Audit access check \(count) failed: \(what)") }
}

struct Row: Equatable { let id: String }
let savedRows = [Row(id: "a"), Row(id: "b")]
let pageBytes = Data(#"{"logs":[{"id":"a"},{"id":"b"}],"total":2}"#.utf8)

func onDisk() -> Bool { ResponseCache.load(AuditAccess.cacheKey) != nil }

/// A 200 for the first page, the way APIClient.auditLogs stores it: only while its epoch is current.
func serverWrites(epoch: Int) { AuditAccess.saveIfCurrent(epoch, pageBytes) }

/// What the screen reads back from the disk when a reload fails.
func cachedPage() -> (logs: [Row], total: Int?, savedAt: Date)? {
    guard let hit = ResponseCache.load(AuditAccess.cacheKey) else { return nil }
    return (savedRows, 2, hit.savedAt)
}

/// The screen after a good load: rows on screen, the page on disk.
func loadedState() -> AuditPageState<Row> {
    let e = AuditAccess.epoch
    serverWrites(epoch: e)
    check(onDisk(), "cache populated")
    var s = AuditPageState<Row>()
    check(s.loaded(savedRows, total: 2, reachedEnd: true, epoch: e), "current answer accepted")
    return s
}

func assertDenied(_ s: AuditPageState<Row>, _ label: String) {
    check(s.denied, "\(label): denied state shows")
    check(s.logs.isEmpty, "\(label): no rows in memory")
    check(s.total == nil, "\(label): no total in memory")
    check(s.cachedFrom == nil, "\(label): no offline notice")
    check(s.error == nil, "\(label): not the generic error")
    check(!onDisk(), "\(label): first page removed from disk")
}

// 1. Cache populated, then a reload gets 403: nothing old is shown or kept, and the cache is not even read.
do {
    var s = loadedState()
    var cacheRead = false
    s.reloadFailed(APIError.http(403, "Forbidden"), epoch: AuditAccess.epoch, message: "x") { cacheRead = true; return cachedPage() }
    assertDenied(s, "reload 403")
    check(!cacheRead, "reload 403: cache never read")
}

// 2. The same with 401, both as the client throws it (.unauthorized) and as a bare status.
for failure in [APIError.unauthorized, APIError.http(401, nil)] {
    var s = loadedState()
    s.reloadFailed(failure, epoch: AuditAccess.epoch, message: "x") { cachedPage() }
    assertDenied(s, "reload 401")
}

// 3. Rows on screen, then the 15 s auto-refresh gets 403: the old list does not stay visible.
do {
    var s = loadedState()
    s.refreshFailed(APIError.http(403, nil), epoch: AuditAccess.epoch)
    assertDenied(s, "auto-refresh 403")
}

// 4. A first page that came off the disk (offline), then the server comes back with 403.
do {
    _ = loadedState()
    var s = AuditPageState<Row>()
    s.reloadFailed(APIError.offline, epoch: AuditAccess.epoch, message: "offline") { cachedPage() }
    check(s.cachedFrom != nil && s.logs == savedRows, "offline copy shown first")
    s.refreshFailed(APIError.http(403, nil), epoch: AuditAccess.epoch)
    assertDenied(s, "offline copy then 403")
}

// 5. Network failure on reload: the copy on disk is still shown, and kept.
for failure: Error in [APIError.offline, URLError(.notConnectedToInternet)] {
    var s = loadedState()
    s.reloadFailed(failure, epoch: AuditAccess.epoch, message: "offline") { cachedPage() }
    check(!s.denied, "network reload: not denied")
    check(s.logs == savedRows, "network reload: cached rows shown")
    check(s.cachedFrom != nil, "network reload: offline notice")
    check(onDisk(), "network reload: disk copy kept")
}

// 6. Network or server failure on auto-refresh: the list stays exactly as it was.
for failure: Error in [APIError.offline, APIError.http(500, nil), APIError.http(404, nil)] {
    var s = loadedState()
    s.refreshFailed(failure, epoch: AuditAccess.epoch)
    check(!s.denied && s.logs == savedRows && s.total == 2, "refresh failure keeps the list")
    check(onDisk(), "refresh failure keeps the disk copy")
}

// 7. A server error on reload with no copy on disk: the generic error, not the denied state.
do {
    var s = loadedState()
    s.deny()
    var fresh = AuditPageState<Row>()
    fresh.reloadFailed(APIError.http(500, nil), epoch: AuditAccess.epoch, message: "server") { cachedPage() }
    check(!fresh.denied && fresh.logs.isEmpty && fresh.error == "server", "500 without cache: error state")
}

// 8. Review (a): a quiet refresh is in flight when the next page is refused. The refresh's old 200
//    arrives afterwards: it writes no cache and changes no state. A request started after the
//    refusal that succeeds brings the list (and the cache) back.
do {
    var s = loadedState()
    let refreshEpoch = AuditAccess.epoch          // the quiet refresh starts
    let pageEpoch = AuditAccess.epoch             // the next page starts
    s.refreshFailed(APIError.http(403, nil), epoch: pageEpoch)
    assertDenied(s, "next page 403")
    serverWrites(epoch: refreshEpoch)             // the refresh's 200 lands in APIClient.run
    check(!onDisk(), "stale 200: no cache written")
    check(!s.loaded(savedRows, total: 2, reachedEnd: true, epoch: refreshEpoch), "stale 200: refused")
    check(s.denied && s.logs.isEmpty, "stale 200: still denied, no rows")
    s.reloadFailed(APIError.offline, epoch: refreshEpoch, message: "x") { cachedPage() }
    check(s.denied && s.error == nil, "stale failure: ignored")
    s.refreshFailed(APIError.http(403, nil), epoch: refreshEpoch)
    check(s.denied, "stale 403: still denied")

    let newEpoch = AuditAccess.epoch              // the next tick, after the refusal
    check(newEpoch != refreshEpoch, "a refusal starts a new epoch")
    serverWrites(epoch: newEpoch)
    check(s.loaded(savedRows, total: 2, reachedEnd: true, epoch: newEpoch), "new request accepted")
    check(!s.denied && s.logs == savedRows, "access back: list shows again")
    check(onDisk(), "access back: cache written again")

    // And an old 403 that arrives after access came back does not take it away again.
    s.refreshFailed(APIError.http(403, nil), epoch: refreshEpoch)
    check(!s.denied && s.logs == savedRows && onDisk(), "stale 403 after recovery: ignored")
}

// 9. Review (b): the open entry's refresh gets 401/403. The sheet hands it to the list
//    (AdminAuditSection.accessFailed = refreshFailed): list cleared and cache file removed at once,
//    and the entry's own stale 200 cannot bring anything back.
for failure in [APIError.http(403, nil), APIError.unauthorized] {
    var s = loadedState()
    let entryEpoch = AuditAccess.epoch
    s.refreshFailed(failure, epoch: entryEpoch)
    assertDenied(s, "entry refresh denied")
    check(!AuditAccess.isCurrent(entryEpoch), "entry's epoch is over (its sheet closes, its 200 is ignored)")
}

// 10. Review 2: a 401/403 from a current access epoch denies even when the view's load generation
//     has moved on (a newer reload started). Only ordinary errors and results are filtered by it.
//     The same route serves reload, next page and quiet refresh (AdminAuditSection.accessFailed).
for path in ["reload", "next page", "quiet refresh"] {
    var s = loadedState()
    let epochA = AuditAccess.epoch               // request A starts in load generation 1
    // Reload B starts: generation 2. The epoch is unchanged: a new load is not a refusal.
    check(AuditAccess.isCurrent(epochA), "\(path): a new load does not end the epoch")
    let route = s.failed(APIError.http(403, nil), epoch: epochA, sameLoad: false)
    check(route == .denied, "\(path): 403 from an older load still denies")
    assertDenied(s, "\(path) 403 after a newer load started")
}
for failure in [APIError.unauthorized, APIError.http(401, nil)] {
    var s = loadedState()
    check(s.failed(failure, epoch: AuditAccess.epoch, sameLoad: false) == .denied, "401 from an older load denies")
    assertDenied(s, "401 after a newer load started")
}
// Ordinary errors from an older load are dropped; from the current load they are the caller's.
for failure: Error in [APIError.offline, APIError.http(500, nil), APIError.http(404, nil)] {
    var s = loadedState()
    check(s.failed(failure, epoch: AuditAccess.epoch, sameLoad: false) == .stale, "ordinary error, older load: dropped")
    check(s.failed(failure, epoch: AuditAccess.epoch, sameLoad: true) == .ordinary, "ordinary error, current load: handled")
    check(!s.denied && s.logs == savedRows && onDisk(), "ordinary error leaves list and cache")
}
// A 403 from an ended epoch (an earlier refusal) is stale, whatever the load.
do {
    var s = loadedState()
    let old = AuditAccess.epoch
    s.deny()
    let e = AuditAccess.epoch
    serverWrites(epoch: e)
    check(s.loaded(savedRows, total: 2, reachedEnd: true, epoch: e), "access back")
    check(s.failed(APIError.http(403, nil), epoch: old, sameLoad: true) == .stale, "403 from an ended epoch: stale")
    check(!s.denied && s.logs == savedRows && onDisk(), "ended-epoch 403 changes nothing")
}

// 11. Review 3: an OLD reload is denied while the newest reload is still in flight. The newest
//     reload then ends (ordinary error, an answer from the ended epoch, success from the ended epoch,
//     or a 403 of its own): its spinner is always cleared, so the no-access state shows and the quiet
//     refresh (which waits for `loading`) runs again. Mirrors AdminAuditSection.reload: reloadStarted,
//     failed(sameLoad:), and a deferred reloadSettled(isNewest:).
enum NewestEnd { case offline, serverError, staleSuccess, ownDenial }
for end in [NewestEnd.offline, .serverError, .staleSuccess, .ownDenial] {
    var s = loadedState()
    s.reloadStarted()                              // reload A (generation 1)
    let epochA = AuditAccess.epoch
    s.reloadStarted()                              // reload B (generation 2), same epoch
    let epochB = AuditAccess.epoch
    check(s.failed(APIError.http(403, nil), epoch: epochA, sameLoad: false) == .denied, "old reload denied")
    s.reloadSettled(isNewest: false)               // A ends: not the newest
    check(s.loading, "\(end): newest reload still in flight after the old one ends")
    switch end {
    case .offline:
        check(s.failed(APIError.offline, epoch: epochB, sameLoad: true) == .stale, "offline after revoke: stale")
    case .serverError:
        check(s.failed(APIError.http(500, nil), epoch: epochB, sameLoad: true) == .stale, "500 after revoke: stale")
    case .staleSuccess:
        check(!s.loaded(savedRows, total: 2, reachedEnd: true, epoch: epochB), "200 after revoke: refused")
    case .ownDenial:
        check(s.failed(APIError.http(403, nil), epoch: epochB, sameLoad: true) == .stale, "second 403 in ended epoch: stale")
    }
    s.reloadSettled(isNewest: true)                // B ends: the newest
    check(!s.loading, "\(end): loading cleared")
    check(!s.showsSpinner, "\(end): no spinner over the no-access state")
    check(s.denied && s.logs.isEmpty && !onDisk(), "\(end): forbidden view, no rows, no cache")
}

// The same when the newest reload started after the refusal (a new epoch) and fails ordinarily:
// loading is cleared and the screen still says no access (the refusal stands until a success).
do {
    var s = loadedState()
    s.refreshFailed(APIError.http(403, nil), epoch: AuditAccess.epoch)
    s.reloadStarted()
    let e = AuditAccess.epoch
    check(s.failed(APIError.offline, epoch: e, sameLoad: true) == .ordinary, "new-epoch offline: ordinary")
    s.reloadFailed(APIError.offline, epoch: e, message: "offline") { cachedPage() }
    s.reloadSettled(isNewest: true)
    check(!s.loading && !s.showsSpinner && s.denied && s.logs.isEmpty, "new-epoch offline: no spinner, still denied")
}

// Next page and quiet refresh denied while a reload is in flight: they never touch `loading`, the
// newest reload still settles it, and nothing else holds the quiet refresh back.
for path in ["next page", "quiet refresh"] {
    var s = loadedState()
    s.reloadStarted()
    let e = AuditAccess.epoch
    check(s.failed(APIError.http(403, nil), epoch: e, sameLoad: false) == .denied, "\(path) denied during reload")
    check(s.loading, "\(path): reload's loading untouched by the page or refresh")
    check(s.failed(APIError.offline, epoch: e, sameLoad: true) == .stale, "\(path): reload's later failure is stale")
    s.reloadSettled(isNewest: true)
    check(!s.loading && !s.showsSpinner && s.denied, "\(path): spinner cleared, forbidden view shows")
}

AuditAccess.revoke()
print("Audit access: \(count) checks passed")
