p = "apps/apple/Engine/LocalModel.swift"
s = open(p).read()
a = "        Memory.memoryLimit = Memory.activeMemory + Self.workingMemory\n"
assert s.count(a) == 1
s = s.replace(a, """        let tries = ProcessInfo.processInfo.environment
        let limit = tries["TRY_LIMIT_GB"].flatMap(Double.init).map { Int($0 * 1_073_741_824) } ?? Self.workingMemory
        if limit > 0 { Memory.memoryLimit = Memory.activeMemory + limit }
        report("try limit \\(limit) sync \\(tries["TRY_SYNC"] ?? "no") active \\(Memory.activeMemory)")
""")
b = "        session.generateParameters.maxTokens = "
assert s.count(b) == 1
s = s.replace(b, """        if ProcessInfo.processInfo.environment["TRY_SYNC"] == "1" {
            session.generateParameters.prefill.progress = { _, _ in Stream.gpu.synchronize() }
        }
""" + b)
open(p, "w").write(s)
