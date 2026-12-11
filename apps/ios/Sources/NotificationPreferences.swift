import Foundation

// Settings → Notifications, the same two switches as the web's NotificationsSection
// (apps/web/src/routes/_app/settings.tsx): "Email notifications" (emailEnabled) and
// "Automation notifications" (automation). GET /api/notifications/preferences answers with the flat
// preference fields (plus the same object under `preferences`); PATCH takes only the key that changed,
// e.g. {"emailEnabled": false}, and answers in the same shape.
//
// Foundation only, so scripts/check-native-contracts.sh can compile it with its test.

enum NotificationPrefKey: String, CaseIterable, Sendable {
    case emailEnabled
    case automation
}

/// The keys this screen shows. A key the server leaves out (an older server) is nil and its row is not
/// drawn, so the app never shows or saves a guess.
struct NotificationPrefs: Decodable, Equatable, Sendable {
    var emailEnabled: Bool?
    var automation: Bool?

    init(emailEnabled: Bool? = nil, automation: Bool? = nil) {
        self.emailEnabled = emailEnabled
        self.automation = automation
    }

    subscript(key: NotificationPrefKey) -> Bool? {
        get {
            switch key {
            case .emailEnabled: return emailEnabled
            case .automation: return automation
            }
        }
        set {
            switch key {
            case .emailEnabled: emailEnabled = newValue
            case .automation: automation = newValue
            }
        }
    }

    /// The rows to draw, in the web's order.
    var shownKeys: [NotificationPrefKey] { NotificationPrefKey.allCases.filter { self[$0] != nil } }

    /// The PATCH body for one switch: only that key, so every other setting keeps its stored value.
    static func patchBody(_ key: NotificationPrefKey, _ on: Bool) -> [String: Bool] { [key.rawValue: on] }
}

/// The optimistic switch: the new value shows at once, one save at a time, and a failed save puts the old
/// value back.
struct NotificationToggleState: Equatable, Sendable {
    private(set) var prefs: NotificationPrefs
    /// The key being saved; every switch is disabled until it settles.
    private(set) var saving: NotificationPrefKey?
    /// The key whose last save failed (its error line shows under it).
    private(set) var failed: NotificationPrefKey?
    private var previous: Bool?

    init(_ prefs: NotificationPrefs) { self.prefs = prefs }

    /// Shows `on` for `key` and returns true when a save should start. False while another save is
    /// running, when the server never sent the key, or when the value is unchanged.
    mutating func begin(_ key: NotificationPrefKey, _ on: Bool) -> Bool {
        guard saving == nil, let current = prefs[key], current != on else { return false }
        previous = current
        prefs[key] = on
        saving = key
        failed = nil
        return true
    }

    /// The save went through: keep what the server stored for that key.
    mutating func succeed(_ server: NotificationPrefs) {
        guard let key = saving else { return }
        if let stored = server[key] { prefs[key] = stored }
        saving = nil
        previous = nil
    }

    /// The save failed: the switch goes back to what it was.
    mutating func fail() {
        guard let key = saving else { return }
        prefs[key] = previous
        failed = key
        saving = nil
        previous = nil
    }
}
