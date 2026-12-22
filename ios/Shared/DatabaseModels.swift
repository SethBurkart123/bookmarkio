import Foundation

/// A row of a database, named as its values are: "page:<id>" or "bookmark:<id>" (rowKey in src/contracts.ts).
struct DatabaseRow: Hashable, Identifiable {
    let database: String
    let key: String

    var id: Self { self }
}

/// GET /api/pages/:id for a page of kind "database": the parts a row's form shows.
struct DatabasePage: Decodable {
    struct Contents: Decodable {
        let properties: [DatabaseProperty]
        let values: [String: [String: PropertyValue]]
    }

    let title: String
    let database: Contents
}

/// One of a database's own columns (DbProperty in src/contracts.ts).
struct DatabaseProperty: Decodable, Identifiable {
    struct Option: Decodable, Hashable {
        let value: String
        let color: String?
    }

    let id: String
    let name: String
    /// "text", "number", "select", "multi", "date", "checkbox" or "url".
    let type: String
    let options: [Option]?

    /// The colours new options take in turn (OPTION_COLORS in ui/notes/database/values.tsx).
    private static let colors = ["blue", "green", "orange", "purple", "pink", "teal", "yellow", "red", "gray"]

    /// The property as the server has it, with an option for each of these values that is new to it.
    static func adding(_ values: [String: PropertyValue], to property: [String: Any]) -> [String: Any] {
        guard let id = property["id"] as? String, let value = values[id], property["type"] as? String == "multi" else { return property }
        var property = property, options = property["options"] as? [[String: Any]] ?? []
        for name in value.list where !options.contains(where: { $0["value"] as? String == name }) {
            options.append(["value": name, "color": colors[options.count % colors.count]])
        }
        property["options"] = options
        return property
    }
}

/// What a row has for a property. The type of the property decides which form it is read and written in.
enum PropertyValue: Decodable, Hashable {
    case empty, checked(Bool), number(Double), string(String), strings([String])

    init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer()
        if let checked = try? value.decode(Bool.self) { self = .checked(checked) }
        else if let number = try? value.decode(Double.self) { self = .number(number) }
        else if let string = try? value.decode(String.self) { self = .string(string) }
        else if let strings = try? value.decode([String].self) { self = .strings(strings) }
        else { self = .empty }
    }

    /// As JSONSerialization writes it.
    var json: Any {
        switch self {
        case .empty: NSNull()
        case let .checked(checked): checked
        case let .number(number): number
        case let .string(string): string
        case let .strings(strings): strings
        }
    }

    var text: String {
        get {
            switch self {
            case .empty: ""
            case let .checked(checked): checked ? "Yes" : "No"
            case let .number(number): number.formatted(.number.grouping(.never).precision(.significantDigits(1...15)))
            case let .string(string): string
            case let .strings(strings): strings.joined(separator: ", ")
            }
        }
        set { self = newValue.isEmpty ? .empty : .string(newValue) }
    }

    var isChecked: Bool {
        get { self == .checked(true) }
        set { self = .checked(newValue) }
    }

    var list: [String] {
        get {
            switch self {
            case let .strings(strings): strings
            case let .string(string): [string]
            default: []
            }
        }
        set { self = newValue.isEmpty ? .empty : .strings(newValue) }
    }

    /// A calendar day, kept as "2026-01-15" whatever the time zone; a moment is the day it falls on here.
    var day: Date? {
        get { (try? Self.dayStyle.parse(text)) ?? ISODate.parse(text) }
        set { self = newValue.map { .string($0.formatted(Self.dayStyle)) } ?? .empty }
    }

    private static var dayStyle: Date.ISO8601FormatStyle { Date.ISO8601FormatStyle(timeZone: .current).year().month().day() }
}
