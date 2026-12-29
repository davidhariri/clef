import SwiftUI

struct PersonDetails: View {
    let server: Server
    let connection: Connection
    let id: String
    @Environment(\.dismiss) private var dismiss
    @State private var devices: [PersonDevice]?
    @State private var renaming = false
    @State private var name = ""
    @State private var removing = false
    @State private var working = false
    @State private var failure: String?

    private var person: Person? { server.people?.people.first { $0.id == id } }
    private var title: String { person?.name ?? "" }
    private var isMe: Bool { id == server.people?.you }

    var body: some View {
        SettingsForm {
            Section {
                VStack(spacing: 8) {
                    PersonAvatar(name: title, size: 72)
                    Text(verbatim: title).font(.title2.weight(.semibold)).accessibilityAddTraits(.isHeader)
                    if let joined { Text(joined).font(settingsDetail).foregroundStyle(Color.quiet) }
                }
                .frame(maxWidth: .infinity)
                .bareRow()
            }

            if !isMe, let devices, !devices.isEmpty {
                Section {
                    ForEach(devices) { device in
                        DeviceRow(device: device) { remove(device) }
                    }
                } header: {
                    Text("Devices")
                } footer: {
                    Text("Removing a device signs it out. \(title) can’t use it again without a new code.")
                }
            }

            Section {
                Button("Rename…") {
                    name = title
                    renaming = true
                }
                .rowAction()
                if !isMe { Button("Remove \(title)…") { removing = true }.destructiveText() }
            } footer: {
                if !isMe {
                    Text("Removing \(title) signs out every device and deletes \(title)’s private agents. Shared agents stay, and you can change them.")
                }
            }
        }
        .disabled(working)
        #if os(macOS)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
        }
        .toolbar(removing: .title)
        #else
        .navigationTitle(title)
        .toolbarTitleDisplayMode(.inline)
        #endif
        .task { await load() }
        .alert("Rename \(title)", isPresented: $renaming) {
            TextField("Name", text: $name)
            Button("Cancel", role: .cancel) {}
            Button("Save") {
                perform { server.receive(try await ChatAPI.renamePerson(connection, id: id, name: name.trimmed)) }
            }
            .disabled(name.trimmed.isEmpty)
        } message: {
            Text("Everyone sees this name in shared chats.")
        }
        .alert("Remove \(title)?", isPresented: $removing) {
            Button("Cancel", role: .cancel) {}
            Button("Remove", role: .destructive) {
                perform {
                    try await ChatAPI.removePerson(connection, id: id)
                    try? await server.refreshPeople()
                    try? await server.refresh()
                    dismiss()
                }
            }
        } message: {
            Text("This erases \(title)’s private agents with their chats and files. You can’t undo this.")
        }
        .alert("Couldn’t make this change", isPresented: Binding(
            get: { failure != nil }, set: { if !$0 { failure = nil } }
        )) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(failure ?? "")
        }
    }

    private var joined: String? {
        if person?.isInvited == true { return "Invited" }
        guard !isMe, let first = devices?.map(\.added).min() else { return nil }
        return "Joined \(first.formatted(.dateTime.month(.wide).day()))"
    }

    private func load() async {
        devices = try? await ChatAPI.devices(connection, of: id)
    }

    private func remove(_ device: PersonDevice) {
        perform {
            try await ChatAPI.removeDevice(connection, device.id, of: id)
            await load()
        }
    }

    private func perform(_ change: @escaping () async throws -> Void) {
        working = true
        Task {
            defer { working = false }
            do {
                try await change()
            } catch {
                failure = PeopleError.message(for: error)
            }
        }
    }
}

struct DeviceRow: View {
    let device: PersonDevice
    let remove: () -> Void
    @State private var confirming = false

    var body: some View {
        HStack(spacing: 12) {
            SettingsRow(symbol: device.symbol, title: Text(verbatim: device.name),
                        detail: Text(device.current ? "This device" : device.lastUse))
            if !device.current { Button("Remove") { confirming = true }.rowControl() }
        }
        .alert("Remove \(device.name)?", isPresented: $confirming) {
            Button("Cancel", role: .cancel) {}
            Button("Remove", role: .destructive, action: remove)
        } message: {
            Text("This signs it out right away.")
        }
    }
}
