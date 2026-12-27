struct RecentChats {
    private static let limit = 5
    private var chats: [(id: String, messages: [Snapshot.Message])] = []

    func messages(in id: String) -> [Snapshot.Message] {
        chats.first { $0.id == id }?.messages ?? []
    }

    mutating func remember(_ messages: [Snapshot.Message], in id: String) {
        chats.removeAll { $0.id == id }
        guard !messages.isEmpty else { return }

        chats.append((id, messages))
        if chats.count > Self.limit { chats.removeFirst() }
    }

    mutating func keep(_ ids: Set<String>) {
        chats.removeAll { !ids.contains($0.id) }
    }

    mutating func hideDiagnostics() {
        for index in chats.indices { chats[index].messages.removeAll { !$0.isAlwaysShown } }
    }
}
