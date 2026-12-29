#if os(iOS)
import Intents

enum AgentSuggestion {
    static func donate(_ agent: Conversation) async {
        let intent = INSendMessageIntent(
            recipients: nil, outgoingMessageType: .outgoingMessageText, content: nil,
            speakableGroupName: INSpeakableString(spokenPhrase: agent.name), conversationIdentifier: agent.id,
            serviceName: nil, sender: nil, attachments: nil
        )
        let picture = AgentPicture.image(shape: agent.look.shape, color: agent.look.color)
        intent.setImage(picture, forParameterNamed: \.speakableGroupName)

        let interaction = INInteraction(intent: intent, response: nil)
        interaction.direction = .outgoing
        interaction.groupIdentifier = agent.id
        try? await interaction.donate()
    }

    static func remove(_ id: String) {
        INInteraction.delete(with: id, completion: nil)
    }

    static func removeAll() {
        INInteraction.deleteAll(completion: nil)
    }
}
#endif
