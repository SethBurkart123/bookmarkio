import SwiftUI

/// A database's row as a form: the post or page it stands for, then a field for each of the database's own properties.
/// Done saves only what was changed here, so values edited elsewhere meanwhile stay.
struct DatabaseRowSheet: View {
    let row: DatabaseRow
    let open: (Route) -> Void
    @State private var page: DatabasePage?
    @State private var edits: [String: PropertyValue] = [:]
    @State private var saving = false
    @State private var error: String?
    @Environment(Account.self) private var account
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Button { dismiss(); open(row.route) } label: {
                        HStack { title; Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary) }
                    }
                    .buttonStyle(.plain)
                    .disabled(!edits.isEmpty) // saved or dropped first
                }
                Section {
                    if let page {
                        ForEach(page.database.properties) { PropertyField(property: $0, value: value($0)) }
                    } else if error == nil {
                        ProgressView().frame(maxWidth: .infinity)
                    }
                } footer: {
                    if let error { Text(error).bookmarkioFont(.footnote).foregroundStyle(.red) }
                }
            }
            .rows()
            .navigationTitle(page?.title ?? "")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction) }
                ToolbarItem(placement: .confirmationAction) {
                    if saving { ProgressView() } else { Button("Done", action: save) }
                }
            }
        }
        .presentationDetents([.medium, .large])
        .interactiveDismissDisabled(!edits.isEmpty)
        .task { do { page = try await account.client.database(id: row.database) } catch { failed(error) } }
    }

    @ViewBuilder private var title: some View {
        switch row.route {
        case let .bookmark(id, _):
            if let post = account.library.posts[id] { BookmarkRow(bookmark: post) } else { fallback("Open Post") }
        case let .page(id):
            if let page = account.pages.page(id) { PageRow(page: page, children: 0) } else { fallback("Open Page") }
        default: EmptyView()
        }
    }

    private func fallback(_ text: String) -> some View {
        Text(text).frame(maxWidth: .infinity, alignment: .leading).contentShape(.rect)
    }

    private func value(_ property: DatabaseProperty) -> Binding<PropertyValue> {
        let saved = page?.database.values[row.key]?[property.id] ?? .empty
        return Binding { edits[property.id] ?? saved } set: { edits[property.id] = $0 == saved ? nil : $0 }
    }

    private func save() {
        guard !edits.isEmpty else { return dismiss() }
        saving = true
        error = nil
        Task {
            defer { saving = false }
            do {
                try await account.client.setValues(edits, of: row)
                dismiss()
            } catch { failed(error) }
        }
    }

    /// Said in the sheet, which covers the app's own alert; a session that ended still goes back to Connect.
    private func failed(_ error: Error) {
        self.error = error.localizedDescription
        if (error as? ServerError)?.signedOut == true { account.report(error) }
    }
}

private extension DatabaseRow {
    /// The post or page the row stands for.
    var route: Route {
        let id = String(key.drop { $0 != ":" }.dropFirst())
        return key.hasPrefix("page:") ? .page(id) : .bookmark(id)
    }
}

/// One property, edited the way its type is on iOS.
private struct PropertyField: View {
    let property: DatabaseProperty
    @Binding var value: PropertyValue

    var body: some View {
        switch property.type {
        case "checkbox":
            Toggle(property.name, isOn: $value.isChecked)
        case "select":
            Picker(property.name, selection: $value.text) {
                Text("None").tag("")
                ForEach(property.choices(with: value.list), id: \.value) { option in
                    Label { Text(option.value) } icon: { option.mark }.tag(option.value)
                }
            }
        case "multi":
            NavigationLink { OptionList(property: property, chosen: $value.list) } label: {
                LabeledContent(property.name, value: value.text)
            }
        case "date":
            LabeledContent(property.name) {
                if let day = value.day {
                    HStack {
                        DatePicker(property.name, selection: Binding { day } set: { value.day = $0 }, displayedComponents: .date).labelsHidden()
                        Button { value = .empty } label: { Label("Clear \(property.name)", systemImage: "xmark.circle.fill").touchTarget() }
                            .labelStyle(.iconOnly).buttonStyle(.plain).foregroundStyle(.tertiary)
                    }
                } else {
                    Button("Set Date") { value.day = .now }
                }
            }
        case "number":
            LabeledContent(property.name) { NumberField(name: property.name, value: $value) }
        case "url":
            LabeledContent(property.name) {
                HStack {
                    field.keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                    if let url = URL(string: value.text), ["http", "https"].contains(url.scheme?.lowercased()) {
                        Link(destination: url) { Image(systemName: "safari").touchTarget() }.accessibilityLabel("Open \(property.name)")
                    }
                }
            }
        case "text":
            LabeledContent(property.name) { field }
        default: // a type this version doesn't know
            LabeledContent(property.name, value: value.text)
        }
    }

    private var field: some View {
        TextField("Empty", text: $value.text, axis: .vertical).multilineTextAlignment(.trailing).accessibilityLabel(property.name)
    }
}

/// Keeps what is typed as it is ("3." on the way to "3.5") beside the number it reads as; red while it reads as none.
private struct NumberField: View {
    let name: String
    @Binding var value: PropertyValue
    @State private var text: String?

    var body: some View {
        TextField("Empty", text: Binding { text ?? value.text } set: { typed in
            text = typed
            value = typed.isEmpty ? .empty : Self.number(typed).map(PropertyValue.number) ?? value
        })
        .keyboardType(.numbersAndPunctuation)
        .multilineTextAlignment(.trailing)
        .foregroundStyle(text.map { $0.isEmpty || Self.number($0) != nil } ?? true ? Color.primary : .red)
        .accessibilityLabel(name)
    }

    private static func number(_ text: String) -> Double? { try? Double(text, format: .number) }
}

/// A multi-select's options to tick, and a field for a new one.
private struct OptionList: View {
    let property: DatabaseProperty
    @Binding var chosen: [String]
    @State private var new = ""

    var body: some View {
        List {
            TextField("New Option", text: $new).submitLabel(.done).onSubmit(add)
            ForEach(property.choices(with: chosen), id: \.value) { option in
                let on = chosen.contains(option.value)
                Button { if on { chosen.removeAll { $0 == option.value } } else { chosen.append(option.value) } } label: {
                    HStack {
                        Label { Text(option.value) } icon: { option.mark }
                        Spacer()
                        if on { Image(systemName: "checkmark").foregroundStyle(.tint).fontWeight(.semibold) }
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        .rows()
        .navigationTitle(property.name)
        .onDisappear(perform: add)
    }

    /// The server takes names of up to 200 characters.
    private func add() {
        let name = String(new.trimmingCharacters(in: .whitespaces).prefix(200))
        if !name.isEmpty, !chosen.contains(name) { chosen.append(name) }
        new = ""
    }
}

private extension DatabaseProperty {
    /// Its options, and any value the row has that is no longer one.
    func choices(with chosen: [String]) -> [Option] {
        let options = options ?? []
        return options + chosen.filter { name in !options.contains { $0.value == name } }.map { Option(value: $0, color: nil) }
    }
}

private extension DatabaseProperty.Option {
    /// Its colour as a dot, as tags have.
    var mark: Image { Facets.Tag(name: value, count: 0, color: color, icon: nil).mark }
}
