import SwiftUI

struct DeviceSettings: View {
    let server: Server
    let connection: Connection

    var body: some View {
        SettingsForm { DevicesSection(server: server, connection: connection) }
            .navigationTitle("Your Devices")
            .toolbarTitleDisplayMode(.inline)
    }
}

struct DevicesSection: View {
    let server: Server
    let connection: Connection
    @State private var devices: [PersonDevice]?
    @State private var adding = false
    @State private var failure: String?

    var body: some View {
        Section {
            if let devices {
                if !devices.contains(where: \.current) {
                    SettingsRow(symbol: PersonDevice.symbol(for: DeviceIdentity.kind), title: Text(verbatim: DeviceIdentity.kind),
                                detail: Text("This device, signed in with the server’s token"))
                }
                ForEach(devices) { device in
                    DeviceRow(device: device) { remove(device) }
                }
            }
            Button("Add a Device…") { adding = true }
                .rowAction()
                .disabled(server.people == nil)
        } header: {
            #if os(macOS)
            Text("Your devices")
            #endif
        } footer: {
            if let failure {
                Text(failure).foregroundStyle(.red)
            } else {
                Text("If you lose a device, remove it here. Your other devices stay signed in.")
            }
        }
        .task(id: adding) { if !adding { await load() } }
        .sheet(isPresented: $adding) {
            #if os(macOS)
            PhonePairing(server: server, connection: connection)
            #else
            InvitationView(connection: connection, person: nil, me: server.people?.me)
            #endif
        }
    }

    private func load() async {
        failure = nil
        do {
            if server.people == nil { try await server.refreshPeople() }
            guard let you = server.people?.you else { return }
            devices = try await ChatAPI.devices(connection, of: you)
        } catch {
            if !Task.isCancelled { failure = PeopleError.message(for: error) }
        }
    }

    private func remove(_ device: PersonDevice) {
        guard let you = server.people?.you else { return }
        Task {
            do {
                try await ChatAPI.removeDevice(connection, device.id, of: you)
                await load()
            } catch {
                failure = PeopleError.message(for: error)
            }
        }
    }
}

struct LeaveServer: View {
    let server: Server
    @State private var confirming = false
    @State private var leaving = false
    @State private var failure: String?

    private var owner: String { server.people?.owner?.name ?? "This Server" }

    var body: some View {
        Section {
            Button("Leave \(owner)’s Homeward…") { confirming = true }
                .destructiveText()
                .disabled(leaving)
        }
        .alert("Leave \(owner)’s Homeward?", isPresented: $confirming) {
            Button("Cancel", role: .cancel) {}
            Button("Leave", role: .destructive) { leave() }
        } message: {
            Text("This signs out all your devices and erases your private agents with their chats and files. Agents you shared stay. You can’t undo this.")
        }
        .alert("Couldn’t leave", isPresented: Binding(
            get: { failure != nil }, set: { if !$0 { failure = nil } }
        )) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(failure ?? "")
        }
    }

    private func leave() {
        leaving = true
        Task {
            defer { leaving = false }
            do { try await server.leave() } catch { failure = PeopleError.message(for: error) }
        }
    }
}
