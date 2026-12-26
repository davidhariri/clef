import Foundation

@main
struct ChatAPIProbe {
    static func snapshot(_ status: String, remaining: Int? = nil, total: Int = 2) throws -> Snapshot {
        var fields: [String: Any] = ["id": "1", "messages": [], "status": status]
        if let remaining { fields["helpers"] = ["remaining": remaining, "total": total] }

        let data = try JSONSerialization.data(withJSONObject: fields)
        return try JSONDecoder().decode(Snapshot.self, from: data)
    }

    static func main() throws {
        let idle = try snapshot("idle")
        let both = try snapshot("idle", remaining: 2)
        let one = try snapshot("idle", remaining: 1)
        let replying = try snapshot("responding", remaining: 1)
        let finishing = try snapshot("idle", remaining: 0)
        let solo = try snapshot("idle", remaining: 1, total: 1)

        precondition(idle.helpers == nil && idle != both)
        precondition(both.status == "idle" && both.helpers?.status == "2 helpers working")
        precondition(one != both && one.helpers?.status == "1 of 2 helpers left")
        precondition(replying.status == "responding" && replying.helpers == one.helpers)
        precondition(finishing != idle && finishing.helpers?.status == "Finishing up")
        precondition(solo != one && solo.helpers?.status == "1 helper working")

        for (remaining, total) in [(-1, 1), (2, 1), (0, 0), (1, 3)] {
            let invalid = try snapshot("idle", remaining: remaining, total: total)
            precondition(invalid.helpers?.status == nil)
        }

        print("Chat snapshot checks passed")
    }
}
