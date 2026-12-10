import Foundation

typealias L = ProjectsFilterLogic
var checks = 0
func check(_ ok: Bool, _ what: String) { checks += 1; precondition(ok, "Projects filter: \(what)") }

// Options: only what the server's ProjectStatus has, in the menu's order.
check(L.statusValues == ["all", "ACTIVE", "COMPLETED", "ARCHIVED"], "options")
check(L.normalized("COMPLETED") == "COMPLETED" && L.normalized("all") == "all", "kept values")
check(L.normalized("ON_HOLD") == "all" && L.normalized("PLANNING") == "all" && L.normalized("") == "all", "dropped values")

// Tree: Clients > Brand work, Operations, Archive (empty).
let parentOf: [String: String?] = ["clients": nil, "brand": "clients", "ops": nil, "archive": nil]
check(L.shownFolderIds(filterActive: false, parentOf: parentOf, matchingFolderIds: ["brand"]) == nil, "no filter shows all")
check(L.shownFolderIds(filterActive: true, parentOf: parentOf, matchingFolderIds: ["brand", nil]) == ["brand", "clients"],
      "a match in a subfolder shows the path to it and nothing else")
check(L.shownFolderIds(filterActive: true, parentOf: parentOf, matchingFolderIds: []) == [], "zero matches show no folder")
check(L.shownFolderIds(filterActive: true, parentOf: parentOf, matchingFolderIds: ["gone"]) == [], "unknown folder")
let loop: [String: String?] = ["a": "b", "b": "a"]
check(L.shownFolderIds(filterActive: true, parentOf: loop, matchingFolderIds: ["a"]) == ["a", "b"], "a cycle ends")

// "No folder": filter result and drop target (Argus, PR #12).
check(!L.showsUnfiledRow(hasFolders: false, filterActive: false, unfiledMatches: 3, dragActive: true), "no folders, no target")
check(L.showsUnfiledRow(hasFolders: true, filterActive: false, unfiledMatches: 0, dragActive: false), "unfiltered keeps it")
check(L.showsUnfiledRow(hasFolders: true, filterActive: true, unfiledMatches: 2, dragActive: false), "filtered with matches")
check(!L.showsUnfiledRow(hasFolders: true, filterActive: true, unfiledMatches: 0, dragActive: false),
      "filtered, no unfiled match, no drag: hidden")
check(L.showsUnfiledRow(hasFolders: true, filterActive: true, unfiledMatches: 0, dragActive: true),
      "the only match sits in a folder: the target is there during the drag")

print("Projects filter: \(checks) checks passed")
