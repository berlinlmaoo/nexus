import Foundation

var checks = 0
func check(_ condition: @autoclosure () -> Bool, _ name: String) { precondition(condition(), name); checks += 1 }

func decode(_ json: String) -> NotificationPrefs {
    try! JSONDecoder().decode(NotificationPrefs.self, from: Data(json.utf8))
}

// GET's shape: the flat fields plus the same object under `preferences` (route.ts).
let server = decode(#"{"emailEnabled":true,"desktopEnabled":false,"automation":false,"taskAssigned":true,"preferences":{"emailEnabled":true,"automation":false}}"#)
check(server == NotificationPrefs(emailEnabled: true, automation: false), "GET decodes the flat emailEnabled and automation")
check(server.shownKeys == [.emailEnabled, .automation], "both rows show, email first as on the web")

let older = decode(#"{"emailEnabled":false}"#)
check(older.shownKeys == [.emailEnabled], "a key the server leaves out has no row")
check(decode("{}").shownKeys.isEmpty, "no keys: nothing to show, so no guessed switch")

check(NotificationPrefs.patchBody(.emailEnabled, false) == ["emailEnabled": false], "PATCH sends only the changed key")
check(NotificationPrefs.patchBody(.automation, true) == ["automation": true], "automation keeps its wire name")

// Optimistic switch, then a failed save puts the old value back.
var state = NotificationToggleState(server)
check(state.begin(.emailEnabled, false), "a change starts a save")
check(state.prefs.emailEnabled == false, "the new value shows at once")
check(state.saving == .emailEnabled, "the row is marked as saving")
check(!state.begin(.automation, true), "a second save waits for the first")
state.fail()
check(state.prefs.emailEnabled == true, "a failed save reverts the switch")
check(state.failed == .emailEnabled && state.saving == nil, "the failure is on that row and the switches are enabled again")

// A save that goes through keeps what the server stored and clears the error.
check(state.begin(.emailEnabled, false), "the person can try again")
check(state.failed == nil, "trying again clears the old error")
state.succeed(NotificationPrefs(emailEnabled: false, automation: false))
check(state.prefs.emailEnabled == false && state.saving == nil, "a saved value stays")

check(!state.begin(.emailEnabled, false), "the same value does not save again")
var olderState = NotificationToggleState(older)
check(!olderState.begin(.automation, true), "a key the server never sent cannot be saved")

print("Notification preferences: \(checks) decoding, PATCH body and optimistic revert checks passed")
