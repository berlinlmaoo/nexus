import Foundation

// The audit log after the server starts refusing (PR #5: only company-workspace admins may read it).
// A 401/403 drops the list in memory AND the first page on disk and shows the no-access state; a
// failure where nobody answered still shows the copy on disk, as before.

var count = 0
func check(_ condition: Bool, _ what: String) {
    count += 1
    if !condition { fatalError("Audit access check \(count) failed: \(what)") }
}

struct Row: Equatable { let id: String }
let savedRows = [Row(id: "a"), Row(id: "b")]

/// Writes a first page to the real response cache, the way APIClient.run does after a 200.
func populateCache() {
    ResponseCache.save(AuditAccess.cacheKey, Data(#"{"logs":[{"id":"a"},{"id":"b"}],"total":2}"#.utf8))
    check(ResponseCache.load(AuditAccess.cacheKey) != nil, "cache populated")
}

/// What the screen reads back from the disk when a reload fails.
func cachedPage() -> (logs: [Row], total: Int?, savedAt: Date)? {
    guard let hit = ResponseCache.load(AuditAccess.cacheKey) else { return nil }
    return (savedRows, 2, hit.savedAt)
}

/// The screen after a good load: rows on screen, the page on disk.
func loadedState() -> AuditPageState<Row> {
    populateCache()
    var s = AuditPageState<Row>()
    s.loaded(savedRows, total: 2, reachedEnd: true)
    return s
}

func assertDenied(_ s: AuditPageState<Row>, _ label: String) {
    check(s.denied, "\(label): denied state shows")
    check(s.logs.isEmpty, "\(label): no rows in memory")
    check(s.total == nil, "\(label): no total in memory")
    check(s.cachedFrom == nil, "\(label): no offline notice")
    check(s.error == nil, "\(label): not the generic error")
    check(ResponseCache.load(AuditAccess.cacheKey) == nil, "\(label): first page removed from disk")
}

// 1. Cache populated, then a reload gets 403: nothing old is shown or kept, and the cache is not even read.
do {
    var s = loadedState()
    var cacheRead = false
    s.reloadFailed(APIError.http(403, "Forbidden"), message: "x") { cacheRead = true; return cachedPage() }
    assertDenied(s, "reload 403")
    check(!cacheRead, "reload 403: cache never read")
}

// 2. The same with 401, both as the client throws it (.unauthorized) and as a bare status.
for failure in [APIError.unauthorized, APIError.http(401, nil)] {
    var s = loadedState()
    s.reloadFailed(failure, message: "x") { cachedPage() }
    assertDenied(s, "reload 401")
}

// 3. Rows on screen, then the 15 s auto-refresh gets 403: the old list does not stay visible.
do {
    var s = loadedState()
    s.refreshFailed(APIError.http(403, nil))
    assertDenied(s, "auto-refresh 403")
}

// 4. A first page that came off the disk (offline), then the server comes back with 403.
do {
    populateCache()
    var s = AuditPageState<Row>()
    s.reloadFailed(APIError.offline, message: "offline") { cachedPage() }
    check(s.cachedFrom != nil && s.logs == savedRows, "offline copy shown first")
    s.refreshFailed(APIError.http(403, nil))
    assertDenied(s, "offline copy then 403")
}

// 5. Network failure on reload: the copy on disk is still shown, and kept.
for failure: Error in [APIError.offline, URLError(.notConnectedToInternet)] {
    var s = loadedState()
    s.reloadFailed(failure, message: "offline") { cachedPage() }
    check(!s.denied, "network reload: not denied")
    check(s.logs == savedRows, "network reload: cached rows shown")
    check(s.cachedFrom != nil, "network reload: offline notice")
    check(ResponseCache.load(AuditAccess.cacheKey) != nil, "network reload: disk copy kept")
}

// 6. Network or server failure on auto-refresh: the list stays exactly as it was.
for failure: Error in [APIError.offline, APIError.http(500, nil), APIError.http(404, nil)] {
    var s = loadedState()
    s.refreshFailed(failure)
    check(!s.denied && s.logs == savedRows && s.total == 2, "refresh failure keeps the list")
    check(ResponseCache.load(AuditAccess.cacheKey) != nil, "refresh failure keeps the disk copy")
}

// 7. A server error on reload with no copy on disk: the generic error, not the denied state.
do {
    AuditAccess.forgetCache()
    var s = AuditPageState<Row>()
    s.reloadFailed(APIError.http(500, nil), message: "server") { cachedPage() }
    check(!s.denied && s.logs.isEmpty && s.error == "server", "500 without cache: error state")
}

// 8. Access given back: the next good answer replaces the denied state.
do {
    var s = loadedState()
    s.refreshFailed(APIError.http(403, nil))
    s.loaded(savedRows, total: 2, reachedEnd: true)
    check(!s.denied && s.logs == savedRows, "access back: list shows again")
}

AuditAccess.forgetCache()
print("Audit access: \(count) checks passed")
