#if os(iOS)
import SwiftUI

struct InvitationView: View {
    let connection: Connection
    let person: Person?
    var me: Person?
    @Environment(\.dismiss) private var dismiss
    @State private var source = CodeSource()
    @State private var attempt = 0

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 20) {
                    if let code = source.code {
                        CodePicture(code: code, label: person.map { "QR code to invite \($0.name)" } ?? "QR code to add a device")
                            .frame(maxWidth: 260)
                        instructions
                        if person != nil { sendLink(code) }
                        note
                    } else if let failure = source.failure {
                        ContentUnavailableView {
                            Label("Couldn’t make a code", systemImage: "qrcode")
                        } description: {
                            Text(failure)
                        } actions: {
                            Button("Try Again") { attempt += 1 }.prominentButton()
                        }
                    } else {
                        ProgressView().frame(height: 260)
                    }
                }
                .multilineTextAlignment(.center)
                .padding(24)
                .frame(maxWidth: 480)
                .frame(maxWidth: .infinity)
            }
            .scrollBounceBehavior(.basedOnSize)
            .pageBackground()
            .navigationTitle(person.map { "Invite \($0.name)" } ?? "Add a Device")
            .toolbarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
            .task(id: attempt) {
                await source.follow(nil, connection: connection, address: connection.server, invited: person)
            }
        }
    }

    private var instructions: some View {
        Text(person.map { "On \($0.name)’s iPhone, open Homeward and tap **Scan QR Code**." }
             ?? "Open Homeward on your new device and tap **Scan QR Code**.")
    }

    private func sendLink(_ code: ServerCode) -> some View {
        ShareLink(item: code.link) {
            Text("Send as Link")
                .font(.headline)
                .foregroundStyle(AgentColor.teal.foreground)
                .frame(maxWidth: .infinity, minHeight: 50)
                .background(AgentColor.teal.bubble, in: Capsule())
        }
        .buttonStyle(.plain)
    }

    private var note: some View {
        VStack(spacing: 10) {
            if let person {
                Text("Works once, until \(source.lastDay). Whoever opens it joins as \(person.name), so send it only to them. Any earlier code stops working.")
                if connection.usesTailscale { Text(TailscaleNote.text(for: person)) }
            } else {
                Text("It works once, for ten minutes, and signs in as \(me?.name ?? "you").")
                if connection.usesTailscale { Text("Your new device also needs Tailscale, signed in to the same account.") }
            }
        }
        .font(.footnote)
        .foregroundStyle(Color.quiet)
    }
}
#endif
