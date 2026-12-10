import Foundation

// The private-projects screen's rules against a real GET /api/admin/calendar-settings body.
let body = Data(#"""
{"settings":{"privateProjectIds":["p2"],"notPrivateProjectIds":["p3"],"privateNamePrefixes":["internal","rahasia"],"audienceUserIds":[]},
 "projects":[
  {"id":"p1","name":"Internal Ops","color":"#7b68ee","folderId":null,"private":true,"privateBy":"prefix"},
  {"id":"p2","name":"Café Launch","color":null,"folderId":"f1","private":true,"privateBy":"list"},
  {"id":"p3","name":"Rahasia Lama","color":"#ef4444","folderId":null,"private":false,"privateBy":null},
  {"id":"p4","name":"Website","color":"#10b981","folderId":null,"private":false,"privateBy":null}
 ]}
"""#.utf8)
let payload = try JSONDecoder().decode(CalendarSettingsPayload.self, from: body)
let prefixes = payload.settings.privateNamePrefixes
precondition(payload.projects.count == 4 && prefixes == ["internal", "rahasia"])

// A settings object without prefixes (an older server) still decodes.
let bare = try JSONDecoder().decode(CalendarSettingsPayload.self, from: Data(#"{"settings":{},"projects":[]}"#.utf8))
precondition(bare.settings.privateNamePrefixes.isEmpty && bare.projects.isEmpty)

let p = payload.projects
precondition(CalendarPrivacy.reason(for: p[0], prefixes: prefixes) == .byName)
precondition(CalendarPrivacy.reason(for: p[1], prefixes: prefixes) == .setByHand)
precondition(CalendarPrivacy.reason(for: p[2], prefixes: prefixes) == .turnedOffByHand)
precondition(CalendarPrivacy.reason(for: p[3], prefixes: prefixes) == nil)

precondition(CalendarPrivacy.filter(p, query: "", onlyPrivate: true).map(\.id) == ["p1", "p2"])
precondition(CalendarPrivacy.filter(p, query: "  cafe ", onlyPrivate: false).map(\.id) == ["p2"])
precondition(CalendarPrivacy.filter(p, query: "WEB", onlyPrivate: true).isEmpty)

precondition(CalendarPrivacy.prefixList(["internal"], or: "or") == "Internal")
precondition(CalendarPrivacy.prefixList(["internal", "rahasia"], or: "atau") == "Internal atau Rahasia")
precondition(CalendarPrivacy.prefixList(["a", "b", "c"], or: "or") == "A, B or C")
precondition(CalendarPrivacy.prefixList([], or: "or") == "")

precondition(CalendarPrivacy.shownOn(p[3], saving: (id: "p3", to: true)) == false)
precondition(CalendarPrivacy.shownOn(p[3], saving: (id: "p4", to: true)) == true)
precondition(CalendarPrivacy.shownOn(p[0], saving: nil) == true)

// GET vs PATCH ordering (Argus, PR #15): the list on screen is whatever was applied last.
var sync = CalendarPrivacySync()
var shown = payload.projects
func apply(_ list: [CalendarSettingsPayload.Project], token: Int) { if sync.accepts(token) { shown = list } }
let website = { (list: [CalendarSettingsPayload.Project]) in list.first { $0.id == "p4" }!.private }
let saved = payload.projects.map { p in
    p.id == "p4" ? CalendarSettingsPayload.Project(id: p.id, name: p.name, color: p.color, private: true, privateBy: "list") : p
}

// 1. A GET starts, a save succeeds, then the old GET returns: the switch keeps the saved value.
let oldGet = sync.beginLoad()!
sync.beginSave(); shown = saved; sync.endSave()
apply(payload.projects, token: oldGet)
precondition(website(shown) == true, "stale GET flipped the saved switch back")

// 2. A GET that started before the save and returns while it is still running is dropped too.
var sync2 = CalendarPrivacySync()
let early = sync2.beginLoad()!
sync2.beginSave()
precondition(!sync2.accepts(early))
sync2.endSave()
precondition(!sync2.accepts(early))

// 3. Pull-to-refresh during a save does not start a load at all.
var sync3 = CalendarPrivacySync()
sync3.beginSave()
precondition(sync3.beginLoad() == nil, "refresh started during a save")
sync3.endSave()

// 4. Otherwise nothing changes: a refresh after the save, with nothing in between, is applied.
let later = sync.beginLoad()!
apply(payload.projects, token: later)
precondition(website(shown) == false)
// A failed save still moves the revision on, so a GET from before it cannot land after it either.
var sync4 = CalendarPrivacySync()
let before = sync4.beginLoad()!
sync4.beginSave(); sync4.endSave()
precondition(!sync4.accepts(before) && sync4.accepts(sync4.beginLoad()!))
print("22 calendar privacy checks passed")
