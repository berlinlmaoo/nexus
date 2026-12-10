import Foundation

/// The Projects screen's status filter, kept free of SwiftUI so the native contract checks can run it
/// (Tests/ProjectsFilter). ProjectsView feeds it ids only.
enum ProjectsFilterLogic {
    /// The statuses the filter offers. Only the ones the server's `ProjectStatus` enum has (ACTIVE,
    /// ARCHIVED, COMPLETED): "Planning" and "On hold" were offered too and could never match a project.
    static let statusValues = ["all", "ACTIVE", "COMPLETED", "ARCHIVED"]

    /// A remembered filter the menu no longer offers (a device that had "On hold" chosen) reads as "all",
    /// so nobody is left on an empty list with no way to see which option is set.
    static func normalized(_ stored: String) -> String {
        statusValues.contains(stored) ? stored : "all"
    }

    /// With a filter on: the folders holding a matching project, directly or in a subfolder, so the tree
    /// shows where the matches are and nothing else. `nil` = no filter, every folder.
    /// - Parameters:
    ///   - parentOf: every folder id → its parent folder id (nil at the top level).
    ///   - matchingFolderIds: the folder id of each project the filter lets through (nil = no folder).
    static func shownFolderIds(filterActive: Bool, parentOf: [String: String?], matchingFolderIds: [String?]) -> Set<String>? {
        guard filterActive else { return nil }
        var out: Set<String> = []
        for start in matchingFolderIds {
            var cursor = start
            // Stops at the top, at a folder it does not know, and at one already added (which also
            // ends a cycle in bad data).
            while let id = cursor, let parent = parentOf[id], out.insert(id).inserted { cursor = parent }
        }
        return out
    }

    /// Whether the "No folder" row is drawn. It is a filter result (the matching projects without a folder)
    /// and a drop target (drag a project out of its folder). Under a filter it shows when it has matches,
    /// and during a drag so the only matching project can still be dragged out of its folder. With nothing
    /// matching there is nothing to drag, so it stays hidden under the empty state.
    /// - Parameter matches: every project the filter lets through, in a folder or not.
    static func showsUnfiledRow(hasFolders: Bool, filterActive: Bool, matches: Int, unfiledMatches: Int, dragActive: Bool) -> Bool {
        guard hasFolders else { return false }
        guard filterActive else { return true }
        return unfiledMatches > 0 || (dragActive && matches > 0)
    }
}
