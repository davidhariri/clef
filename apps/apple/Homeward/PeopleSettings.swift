import SwiftUI

struct PeopleSettings: View {
    let server: Server
    let connection: Connection

    var body: some View {
        SettingsForm { PeopleSection(server: server, connection: connection) }
            .navigationTitle("People")
            .toolbarTitleDisplayMode(.inline)
            .refreshable { try? await server.refreshPeople() }
    }
}

struct PeopleSection: View {
    let server: Server
    let connection: Connection
    @State private var adding = false
    @State private var name = ""
    @State private var ownName = ""
    @State private var inviting: Person?
    @State private var managing: Person?
    @State private var working = false
    @State private var failure: String?

    private var asksOwnName: Bool { server.people?.me?.name == Person.unnamed }

    var body: some View {
        Section {
            ForEach(server.people?.people ?? []) { row($0) }
            Button("Add Person…") {
                name = ""
                ownName = ""
                adding = true
            }
            .rowAction()
            .disabled(working || server.people?.available != true)
        } header: {
            #if os(macOS)
            Text("On this server")
            #endif
        } footer: {
            if server.people?.available == true {
                Text("Everyone gets their own private agents, and can chat with shared ones. Only you can add or remove people.")
            } else {
                Text((server.people == nil ? PeopleError.unsupported : .unavailable).localizedDescription)
            }
        }
        .task { try? await server.refreshPeople() }
        .sheet(item: $inviting) { person in
            #if os(macOS)
            PhonePairing(server: server, connection: connection, invited: person)
            #else
            InvitationView(connection: connection, person: person)
            #endif
        }
        .sheet(item: $managing) { person in
            NavigationStack { PersonDetails(server: server, connection: connection, id: person.id) }
                .sheetSize()
        }
        .alert("Add Person", isPresented: $adding) {
            if asksOwnName { TextField("Your name", text: $ownName) }
            TextField(asksOwnName ? "Their name" : "Name", text: $name)
            Button("Cancel", role: .cancel) {}
            Button("Add") { add() }
                .disabled(name.trimmed.isEmpty || asksOwnName && ownName.trimmed.isEmpty)
        } message: {
            Text(asksOwnName ? "Enter the names you will both see in shared chats." : "Enter the name others will see in shared chats.")
        }
        .alert("Couldn’t add this person", isPresented: Binding(
            get: { failure != nil }, set: { if !$0 { failure = nil } }
        )) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(failure ?? "")
        }
    }

    @ViewBuilder
    private func row(_ person: Person) -> some View {
        if person.isInvited {
            PersonRow(person: person, detail: expiry(person)) {
                Button("Show Code") { inviting = person }.rowControl()
            }
            .contextMenu {
                Button("Manage…", systemImage: "person.crop.circle") { managing = person }
            }
        } else {
            #if os(macOS)
            PersonRow(person: person, detail: detail(person)) {
                Button("Manage…") { managing = person }
            }
            #else
            NavigationLink { PersonDetails(server: server, connection: connection, id: person.id) } label: {
                PersonRow(person: person, detail: detail(person))
            }
            #endif
        }
    }

    private func detail(_ person: Person) -> String? {
        person.id == server.people?.you ? "You, owner" : nil
    }

    private func expiry(_ person: Person) -> String {
        guard let expires = person.invitationExpires, expires > .now else { return "Invited, code expired" }
        return "Invited, code expires \(expires.formatted(.dateTime.month().day()))"
    }

    private func add() {
        let (name, ownName, asksOwnName) = (name.trimmed, ownName.trimmed, asksOwnName)
        working = true
        Task {
            defer { working = false }
            do {
                if asksOwnName, let you = server.people?.you {
                    server.receive(try await ChatAPI.renamePerson(connection, id: you, name: ownName))
                }
                try await ChatAPI.addPerson(connection, name: name)
                try await server.refreshPeople()
                inviting = server.people?.others.first { $0.name == name }
            } catch {
                failure = PeopleError.message(for: error)
            }
        }
    }
}

extension View {
    func rowControl() -> some View {
        #if os(macOS)
        self
        #else
        buttonStyle(.bordered).buttonBorderShape(.capsule).controlSize(.small).tint(Color.quiet)
        #endif
    }
}

extension String {
    var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}

extension PeopleError {
    static func message(for error: Error) -> String {
        if let error = error as? PeopleError { return error.localizedDescription }
        return (error as? ChatError ?? .unavailable).localizedDescription
    }
}
