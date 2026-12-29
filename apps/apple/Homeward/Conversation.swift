import Foundation

struct Conversation: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    var title: String?
    var tint: AgentColor?
    var shape: AgentShape?
    let status: String
    let lastMessage: String?
    let activity: Double?
    var unread: Int? = nil
    var pinned: Int? = nil
    var shared: Bool? = nil
    var sender: String? = nil
    var alerts: Bool? = nil
    var canManage: Bool? = nil
    var canRemove: Bool? = nil

    var name: String { title ?? "Agent" }
    var look: AgentLook { AgentLook(shape: shape ?? .home, color: tint ?? .teal) }
    var isShared: Bool { shared == true }
    var isManaged: Bool { canManage != false }
    var isRemovable: Bool { canRemove != false }
    var validID: Bool { !id.isEmpty && id.allSatisfy { $0.isASCII && $0.isNumber } }
}
