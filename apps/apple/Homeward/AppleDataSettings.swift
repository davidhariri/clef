import SwiftUI

struct AppleDataSettings: View {
    let api: ChatAPI
    let agentName: String
    @Environment(\.openURL) private var openURL
    @State private var allowed: Set<AppleData>?
    @State private var recipient: String?
    @State private var asking: AppleData?
    @State private var refused: AppleData?
    @State private var saving = false
    @State private var failure: String?

    var body: some View {
        SettingsForm {
            if let allowed {
                Section {
                    ForEach(AppleData.available) { data in
                        Toggle(isOn: access(to: data, allowed)) {
                            SettingsRow(symbol: data.icon, title: Text(verbatim: data.title))
                        }
                    }
                } footer: {
                    Text("\(agentName) can ask this \(DeviceIdentity.kind) for what you turn on, while Homeward is open here. It can only read. What it reads stays in its chat after you turn this off.")
                }
                .disabled(saving)
                if let failure { Section { Text(failure).foregroundStyle(.red) } }
            } else if let failure {
                Section {
                    Button("Try Again") { Task { await load() } }.rowAction()
                } footer: {
                    Text(failure)
                }
            } else {
                SettingsLoading(label: "Loading Apple data")
            }
        }
        .sheetTitle("Apple data", back: true)
        .task { await load() }
        .alert("Let \(agentName) read your \(asking?.subject ?? "data")?", isPresented: isPresented($asking), presenting: asking) { data in
            Button("Cancel", role: .cancel) {}
            Button("Allow") { Task { await allow(data) } }
        } message: { data in
            Text(explanation(data))
        }
        .alert("\(refused?.title ?? "Access") is off for Homeward", isPresented: isPresented($refused), presenting: refused) { _ in
            Button("Cancel", role: .cancel) {}
            Button("Open Settings", action: openPrivacySettings)
        } message: { data in
            Text("Allow \(data.title) for Homeward in the settings of this \(DeviceIdentity.kind), then turn it on here.")
        }
    }

    private func explanation(_ data: AppleData) -> String {
        let model = recipient.map { "Answers go to your server and to \($0), which runs this agent’s model." }
            ?? "Answers go to your server and to this agent’s model on it."
        return "\(agentName) can read \(data.contents). \(model) The agent can also use this with its other tools."
    }

    private func access(to data: AppleData, _ allowed: Set<AppleData>) -> Binding<Bool> {
        Binding { allowed.contains(data) } set: { on in
            if on {
                asking = data
            } else {
                Task { await save(allowed.subtracting([data])) }
            }
        }
    }

    private func isPresented(_ item: Binding<AppleData?>) -> Binding<Bool> {
        Binding { item.wrappedValue != nil } set: { if !$0 { item.wrappedValue = nil } }
    }

    private func load() async {
        failure = nil
        do {
            async let current = api.appleData()
            recipient = try await api.settings().provider.recipient
            allowed = try await current
        } catch {
            if !Task.isCancelled { failure = "Couldn’t load this. Check the connection and that your Homeward server is up to date." }
        }
    }

    private func allow(_ data: AppleData) async {
        saving = true
        defer { saving = false }
        failure = nil
        do {
            guard try await AppleDataReader.shared.requestPermission(for: data) else {
                refused = data
                return
            }
        } catch {
            failure = "Couldn’t ask for access to \(data.title). Try again."
            return
        }
        guard let allowed else { return }

        await save(allowed.union([data]))
        if self.allowed?.contains(data) == true { DeviceLink.shared.startSharing() }
    }

    private func save(_ change: Set<AppleData>) async {
        saving = true
        defer { saving = false }
        failure = nil
        do {
            allowed = try await api.appleData(change: change)
        } catch {
            failure = "Couldn’t save this change. Try again."
        }
    }

    private func openPrivacySettings() {
        #if os(macOS)
        let address = "x-apple.systempreferences:com.apple.preference.security?Privacy"
        #else
        let address = UIApplication.openSettingsURLString
        #endif
        if let url = URL(string: address) { openURL(url) }
    }
}
