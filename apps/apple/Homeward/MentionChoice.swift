struct MentionChoice: Equatable, Identifiable {
    let id: String
    let name: String
    var agent: Conversation? = nil
    var detail: String? = nil
    var numbered = false

    init(_ person: Person) {
        id = person.id
        name = person.name
        detail = "Gets an alert"
    }

    init(_ agent: Conversation, answersHere: Bool = false) {
        id = agent.id
        name = agent.name
        self.agent = agent
        detail = answersHere ? "Answers here" : nil
        numbered = !answersHere
    }
}
