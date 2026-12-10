import Foundation

// MARK: - Control Room › Calendar (private projects)
//
// Wire shape of GET/PATCH /api/admin/calendar-settings (server src/app/api/admin/calendar-settings/route.ts,
// web CalendarSettingsPayload). Only what this screen reads is decoded; the rest of `settings` (rollout
// audience, overdue window) is edited nowhere on the phone and is left to the server.
// Kept free of SwiftUI and T() so Tests/CalendarPrivacy can compile it on its own.

struct CalendarSettingsPayload: Decodable, Sendable {
    let settings: Settings
    let projects: [Project]

    struct Settings: Decodable, Sendable {
        /// Lower-case name prefixes that make a project private on their own ("internal", …).
        let privateNamePrefixes: [String]

        init(privateNamePrefixes: [String]) { self.privateNamePrefixes = privateNamePrefixes }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            privateNamePrefixes = (try? c.decodeIfPresent([String].self, forKey: .privateNamePrefixes)) ?? []
        }
        private enum CodingKeys: String, CodingKey { case privateNamePrefixes }
    }

    struct Project: Decodable, Sendable, Identifiable, Equatable {
        let id: String
        let name: String
        let color: String?
        let `private`: Bool
        /// "list" (set by hand) | "prefix" (by its name) | nil (not private).
        let privateBy: String?
    }
}

/// The screen's pure rules, the web CalendarSettingsAdmin's, so the phone shows the same list and the same reasons.
enum CalendarPrivacy {
    /// Why a row is (or is not) private, shown under its name. `nil` says nothing.
    enum Reason: Equatable { case byName, setByHand, turnedOffByHand }

    /// Lower-cased with accents folded, like the web's `fold`, so "cafe" finds "Café".
    static func fold(_ s: String) -> String {
        s.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil).lowercased()
    }

    /// The projects shown for a search and the "Private only" filter, in the server's A–Z order.
    static func filter(_ projects: [CalendarSettingsPayload.Project], query: String, onlyPrivate: Bool) -> [CalendarSettingsPayload.Project] {
        let needle = fold(query.trimmingCharacters(in: .whitespacesAndNewlines))
        return projects.filter { p in
            (!onlyPrivate || p.private) && (needle.isEmpty || fold(p.name).contains(needle))
        }
    }

    /// Whether the name alone would make this project private.
    static func matchesPrefix(_ name: String, prefixes: [String]) -> Bool {
        let n = name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return prefixes.contains { n.hasPrefix($0) }
    }

    static func reason(for p: CalendarSettingsPayload.Project, prefixes: [String]) -> Reason? {
        if p.private {
            switch p.privateBy {
            case "prefix": return .byName
            case "list": return .setByHand
            default: return nil
            }
        }
        // Its name would make it private, so someone switched it off on purpose.
        return matchesPrefix(p.name, prefixes: prefixes) ? .turnedOffByHand : nil
    }

    /// "Internal", "Internal or Rahasia", "Internal, Rahasia or Secret": the prefixes as names, the web's
    /// disjunctive Intl.ListFormat. `or` is the translated word.
    static func prefixList(_ prefixes: [String], or: String) -> String {
        let names = prefixes.map { $0.prefix(1).uppercased() + $0.dropFirst() }
        guard let last = names.last else { return "" }
        if names.count == 1 { return last }
        return names.dropLast().joined(separator: ", ") + " \(or) " + last
    }

    /// The row while its own save is in flight shows where it is going; every other row shows the server's word.
    static func shownOn(_ p: CalendarSettingsPayload.Project, saving: (id: String, to: Bool)?) -> Bool {
        if let saving, saving.id == p.id { return saving.to }
        return p.private
    }
}

/// Orders the screen's GET against its PATCH. Both answer with the whole list, so whichever lands last
/// would win: a GET that left before a save and returns after it would flip the saved switch back while the
/// screen says it saved. Every save moves `revision` on (when it starts and when it ends), a load remembers
/// the revision it started at, and its answer is used only if nothing was saved meanwhile. No load starts
/// while a save runs: pull-to-refresh then simply ends, and the save's own answer is the fresh list.
struct CalendarPrivacySync: Equatable {
    private(set) var revision = 0
    private(set) var saving = false

    mutating func beginSave() { saving = true; revision += 1 }
    mutating func endSave() { saving = false; revision += 1 }

    /// The token to hand back to `accepts`, or nil when a save is running and the load should not start.
    func beginLoad() -> Int? { saving ? nil : revision }

    /// Whether a load that started with `token` may still replace the list.
    func accepts(_ token: Int) -> Bool { !saving && token == revision }
}
