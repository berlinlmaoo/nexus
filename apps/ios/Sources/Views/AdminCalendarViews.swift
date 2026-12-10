import SwiftUI

// MARK: - Control Room › Calendar

/// Which projects the calendar keeps private: staff outside one see its tasks as "Internal task", without
/// the title. Mirrors the web Control Room's CalendarSettingsAdmin: one switch per project, saved the
/// moment it is flipped (PATCH { projectId, private }), no confirmation. BoD / One Above All only; the
/// server re-checks and takes it into effect on the next request.
struct AdminCalendarSection: View {
    @Environment(AuthStore.self) private var auth

    @State private var data: CalendarSettingsPayload?
    @State private var loading = true
    /// Why it didn't load (LoadErrorView: offline and server get Try again, no access does not).
    @State private var failure: Error?
    @State private var query = ""
    @State private var onlyPrivate = false
    /// The one project being saved and the position its switch is going to. One save at a time, as on the web.
    @State private var saving: (id: String, to: Bool)?
    /// What the last save did ("Website is now private").
    @State private var notice: String?
    @State private var toast: FailureToastPayload?
    /// Keeps a GET that started before or during a save from overwriting what the save returned.
    @State private var sync = CalendarPrivacySync()

    private var projects: [CalendarSettingsPayload.Project] { data?.projects ?? [] }
    private var prefixes: [String] { data?.settings.privateNamePrefixes ?? [] }
    private var shown: [CalendarSettingsPayload.Project] {
        CalendarPrivacy.filter(projects, query: query, onlyPrivate: onlyPrivate)
    }

    var body: some View {
        Group {
            if loading && data == nil {
                ProgressView().tint(NX.violetText)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .accessibilityLabel(T("Loading…"))
            } else if data == nil, let failure {
                ScrollView {
                    LoadErrorView(error: failure, what: T("the calendar settings"), retry: { Task { await load() } }, compact: true)
                        .padding(.top, 24)
                }
                .refreshable { await load() }
            } else {
                content
            }
        }
        .task { await load() }
        .failureToast($toast)
    }

    // MARK: layout

    private var content: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                header
                controls
                if let notice {
                    Label(notice, systemImage: "checkmark.circle.fill")
                        .font(NXFont.text(13, .semibold, relativeTo: .subheadline)).foregroundStyle(NX.success)
                }
                list
            }
            .padding(16)
            .frame(maxWidth: 760, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .refreshable { await load() }
        .scrollDismissesKeyboard(.interactively)
    }

    private var header: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: "lock.fill")
                .font(.system(size: 15, weight: .semibold)).foregroundStyle(NX.violetText)
                .frame(width: 36, height: 36)
                .background(NX.accentBg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(T("Private projects"))
                    .font(NXFont.display(17, .bold, relativeTo: .headline)).foregroundStyle(NX.foreground)
                    .accessibilityAddTraits(.isHeader)
                Text(help)
                    .font(NXFont.text(12, relativeTo: .footnote)).foregroundStyle(NX.mutedFg)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var help: String {
        let base = T("Staff outside these projects see their tasks as “Internal task”, without the title. The board and managers see everything.")
        guard !prefixes.isEmpty else { return base }
        let names = CalendarPrivacy.prefixList(prefixes, or: T("or"))
        return base + " " + String(format: T("Projects whose name starts with %@ are private automatically."), names)
    }

    /// Search and the "Private only" filter side by side when they fit, stacked on a narrow phone.
    private var controls: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 10) { searchField.frame(maxWidth: 420); privateOnlyChip; Spacer(minLength: 0) }
            VStack(alignment: .leading, spacing: 10) { searchField; privateOnlyChip }
        }
    }

    private var searchField: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").font(.system(size: 13, weight: .semibold)).foregroundStyle(NX.mutedFg)
                .accessibilityHidden(true)
            TextField(T("Search projects"), text: $query)
                .font(NXFont.text(16, relativeTo: .body)).textInputAutocapitalization(.never).autocorrectionDisabled()
                .submitLabel(.search)
                .accessibilityLabel(T("Search projects"))
            if !query.isEmpty {
                Button { query = "" } label: {
                    Image(systemName: "xmark.circle.fill").foregroundStyle(NX.mutedFg).touchTarget44(drawn: 20)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(T("Clear search"))
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 9)
        .frame(minHeight: 44)
        .nxSoftField(radius: 12)
    }

    private var privateOnlyChip: some View {
        let count = projects.filter(\.private).count
        return Button {
            withAnimation(.easeOut(duration: 0.18)) { onlyPrivate.toggle() }
        } label: {
            Label(String(format: T("Private only (%d)"), count), systemImage: "lock.fill")
                .font(NXFont.text(13, onlyPrivate ? .bold : .semibold, relativeTo: .subheadline))
                .labelStyle(.titleAndIcon)
                .padding(.horizontal, 14).padding(.vertical, 8)
                .nxChoiceChip(on: onlyPrivate)
                .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .fixedSize()
        .accessibilityAddTraits(onlyPrivate ? .isSelected : [])
    }

    @ViewBuilder private var list: some View {
        if projects.isEmpty {
            EmptyState(icon: "folder", title: T("No projects yet."), compact: true)
                .nexusCard(padding: 0, radius: 16)
        } else if shown.isEmpty {
            Text(T("Nothing matches that."))
                .font(NXFont.text(14, relativeTo: .body)).foregroundStyle(NX.mutedFg)
                .frame(maxWidth: .infinity).padding(.vertical, 24)
        } else {
            LazyVStack(spacing: 0) {
                ForEach(Array(shown.enumerated()), id: \.element.id) { idx, p in
                    if idx > 0 { Divider().overlay(NX.border) }
                    row(p)
                }
            }
            .nexusCard(padding: 0, radius: 16)
        }
    }

    private func reasonText(_ r: CalendarPrivacy.Reason) -> String {
        switch r {
        case .byName: return T("by name")
        case .setByHand: return T("set by hand")
        case .turnedOffByHand: return T("turned off by hand")
        }
    }

    /// The whole row flips the switch, like the web's label row: the name is a far bigger target than the
    /// switch itself. VoiceOver reads it as one switch named after the project.
    private func row(_ p: CalendarSettingsPayload.Project) -> some View {
        let isSaving = saving?.id == p.id
        let on = CalendarPrivacy.shownOn(p, saving: saving)
        let reason = CalendarPrivacy.reason(for: p, prefixes: prefixes)
        return Toggle(isOn: Binding(get: { on }, set: { v in Task { await save(p, to: v) } })) {
            HStack(spacing: 12) {
                Circle().fill(p.color.map { Color(hex: $0) } ?? NX.mutedFg)
                    .frame(width: 10, height: 10)
                    .overlay(Circle().strokeBorder(NX.border))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(p.name).font(NXFont.text(15, .medium, relativeTo: .body)).foregroundStyle(NX.foreground)
                        .fixedSize(horizontal: false, vertical: true)
                    if let reason {
                        HStack(spacing: 4) {
                            if p.private { Image(systemName: "lock.fill").font(.system(size: 9, weight: .bold)).accessibilityHidden(true) }
                            Text(reasonText(reason))
                        }
                        .font(NXFont.text(11, p.private ? .semibold : .regular, relativeTo: .caption))
                        .foregroundStyle(p.private ? NX.violetText : NX.mutedFg)
                    }
                }
                Spacer(minLength: 8)
                if isSaving {
                    ProgressView().controlSize(.small).tint(NX.mutedFg).accessibilityLabel(T("Saving…"))
                }
            }
            .contentShape(Rectangle())
            .onTapGesture { if saving == nil { Task { await save(p, to: !p.private) } } }
        }
        .tint(NX.violet)
        .disabled(saving != nil && !isSaving)
        .padding(.horizontal, 14).padding(.vertical, 8)
        .frame(minHeight: 52)
    }

    // MARK: actions

    private func load() async {
        // While a save runs a reload is skipped (the save answers with the whole list anyway), and a list
        // that left before a save finished is dropped, so it can never flip a just-saved switch back.
        guard let token = sync.beginLoad() else { loading = false; return }
        do {
            let fresh = try await APIClient.shared.calendarSettings()
            guard sync.accepts(token) else { loading = false; return }
            data = fresh
            failure = nil
        } catch APIError.unauthorized {
            auth.logout()
        } catch {
            guard sync.accepts(token) else { loading = false; return }
            failure = error
            // A list already on screen stays; a failed pull-to-refresh says so instead of looking current.
            if data != nil { toast = FailureToastPayload(title: String(format: T("Couldn't load %@"), T("the calendar settings")), error: error) }
        }
        loading = false
    }

    private func save(_ p: CalendarSettingsPayload.Project, to on: Bool) async {
        guard saving == nil, on != p.private else { return }
        saving = (p.id, on)
        sync.beginSave()
        notice = nil
        defer { saving = nil; sync.endSave() }
        do {
            data = try await APIClient.shared.setCalendarProjectPrivate(projectId: p.id, isPrivate: on)
            let said = String(format: on ? T("%@ is now private") : T("%@ is no longer private"), p.name)
            notice = said
            AccessibilityNotification.Announcement(said).post()
        } catch APIError.unauthorized {
            auth.logout()
        } catch {
            toast = FailureToastPayload(title: T("Couldn't save."), error: error)
        }
    }
}
