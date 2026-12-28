import CryptoKit
import Foundation

struct Reply: Decodable {
    let title: String
    let body: String
    let tint: AgentColor?
    let shape: AgentShape?
    let badge: Int?

    static func open(_ data: Data, conversation: String, key: SymmetricKey) throws -> Reply {
        let box = try AES.GCM.SealedBox(combined: data)
        let plaintext = try AES.GCM.open(box, using: key, authenticating: Data(conversation.utf8))
        return try JSONDecoder().decode(Reply.self, from: plaintext)
    }
}
