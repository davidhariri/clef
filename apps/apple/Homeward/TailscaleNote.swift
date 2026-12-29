enum TailscaleNote {
    static func text(for person: Person) -> String {
        "\(person.name) also needs Tailscale, and access to this server on your Tailscale network."
    }
}
