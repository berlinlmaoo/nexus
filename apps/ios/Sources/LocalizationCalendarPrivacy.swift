import Foundation

// Control Room › Calendar (private projects). Indonesian from the web's own table, so both say the same.
extension AppLanguage {
    static let indonesianCalendarPrivacy: [String: String] = [
        "Private projects": "Project rahasia",
        "Staff outside these projects see their tasks as “Internal task”, without the title. The board and managers see everything.": "Staff di luar project ini melihat task-task-nya sebagai “Task internal”, tanpa judul. Direksi dan Manager melihat semuanya.",
        "Projects whose name starts with %@ are private automatically.": "Project yang namanya diawali %@ otomatis rahasia.",
        "Private only (%d)": "Rahasia saja (%d)",
        "by name": "berdasarkan nama",
        "set by hand": "diatur manual",
        "turned off by hand": "dimatikan manual",
        "%@ is now private": "%@ sekarang rahasia",
        "%@ is no longer private": "%@ tidak lagi rahasia",
        // Fills "Couldn't load %@" ("%@ tidak bisa dimuat"), hence the capital.
        "the calendar settings": "Pengaturan kalender",
    ]
}
