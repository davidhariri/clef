import Foundation

struct Person: Decodable, Hashable, Identifiable, Sendable {
    let id: String
    let name: String
    var owner: Bool? = nil
    var joined: Bool? = nil
    var invitationExpires: Date? = nil

    static let unnamed = "Owner"
    static let nameLimit = 40

    var isInvited: Bool { joined == false }
}

struct PeopleOverview: Decodable, Equatable, Sendable {
    let you: String
    let available: Bool
    let people: [Person]

    var me: Person? { people.first { $0.id == you } }
    var others: [Person] { people.filter { $0.id != you } }
    var owner: Person? { people.first { $0.owner == true } }
    var isMine: Bool { me?.owner == true }
}

struct PersonDevice: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    let name: String
    let added: Date
    let seen: Date
    let current: Bool

    var symbol: String { Self.symbol(for: name) }

    var lastUse: String {
        let calendar = Calendar.current
        if calendar.isDateInToday(seen) { return "Used today" }
        if calendar.isDateInYesterday(seen) { return "Used yesterday" }
        return "Used \(seen.formatted(.dateTime.month().day()))"
    }

    static func symbol(for name: String) -> String {
        if name.localizedCaseInsensitiveContains("iPhone") { return "iphone" }
        return name.localizedCaseInsensitiveContains("iPad") ? "ipad" : "macbook"
    }
}

struct GroupMembers: Decodable, Equatable, Sendable {
    let you: String
    let people: [Person]

    var others: [Person] { people.filter { $0.id != you } }
    var members: String { (["You"] + others.map(\.name)).formatted(.list(type: .and)) }
}

struct PersonCode: Decodable, Sendable {
    let code: String
    let expires: Date
}

struct InvitationDetails: Decodable, Sendable {
    enum Kind: String, Decodable, Sendable { case person, device }

    let name: String
    let owner: String?
    let kind: Kind
}

enum PeopleError: String, Decodable, LocalizedError {
    case duplicate = "duplicate_name"
    case invalidName = "invalid_name"
    case full = "people_full"
    case unavailable = "people_unavailable"
    case joined = "already_joined"
    case devicesFull = "devices_full"
    case expired = "invalid_code"
    case unsupported

    var errorDescription: String? {
        switch self {
        case .duplicate: "Someone here already has that name."
        case .invalidName: "Use a name of up to \(Person.nameLimit) characters on one line."
        case .full: "This server already has as many people as it can hold."
        case .unavailable: "This server can’t keep the agents of several people apart. Run it in the Homeward app on a Mac."
        case .joined: "This person has already joined."
        case .devicesFull: "Too many devices are signed in. Remove one on another device, then try again."
        case .expired: "This code has expired or was already used. Ask for a new one."
        case .unsupported: "Update Homeward on your server to add people."
        }
    }
}
