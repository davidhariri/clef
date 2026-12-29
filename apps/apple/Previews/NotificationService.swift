import CryptoKit
import Intents
import Security
import UserNotifications

final class NotificationService: UNNotificationServiceExtension {
    override func didReceive(
        _ request: UNNotificationRequest,
        withContentHandler complete: @escaping (UNNotificationContent) -> Void
    ) {
        let original = request.content
        guard let id = original.userInfo["conversationId"] as? String,
              let preview = original.userInfo["preview"] as? String,
              let sealed = Data(base64Encoded: preview),
              let key = readKey(),
              let reply = try? Reply.open(sealed, conversation: id, key: key),
              let content = original.mutableCopy() as? UNMutableNotificationContent else {
            complete(original)
            return
        }

        content.title = reply.title
        if let badge = reply.badge { content.badge = NSNumber(value: badge) }
        if let text = try? AttributedString(markdown: reply.body), !text.characters.isEmpty {
            content.body = String(text.characters)
        } else {
            content.body = reply.body
        }
        complete((try? message(content, from: reply, conversation: id)) ?? content)
    }

    private func message(
        _ content: UNNotificationContent, from reply: Reply, conversation id: String
    ) throws -> UNNotificationContent {
        let sender = INPerson(
            personHandle: INPersonHandle(value: id, type: .unknown), nameComponents: nil,
            displayName: reply.title, image: AgentPicture.image(shape: reply.shape ?? .home, color: reply.tint ?? .teal),
            contactIdentifier: nil, customIdentifier: id
        )
        let intent = INSendMessageIntent(
            recipients: nil, outgoingMessageType: .outgoingMessageText, content: nil, speakableGroupName: nil,
            conversationIdentifier: id, serviceName: nil, sender: sender, attachments: nil
        )
        let interaction = INInteraction(intent: intent, response: nil)
        interaction.direction = .incoming
        interaction.groupIdentifier = id
        interaction.donate(completion: nil)
        return try content.updating(from: intent)
    }

    private func readKey() -> SymmetricKey? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "Clef Preview",
            kSecAttrAccount as String: "key",
            kSecReturnData as String: true
        ]
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data, data.count == 32 else { return nil }

        return SymmetricKey(data: data)
    }
}
