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
print("14 calendar privacy checks passed")
