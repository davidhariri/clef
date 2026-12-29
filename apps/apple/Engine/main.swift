import Foundation

setvbuf(stdout, nil, _IOLBF, 0)

let arguments = CommandLine.arguments
guard
    arguments.count == 3,
    let context = Int(arguments[2]), context > 0,
    let token = ProcessInfo.processInfo.environment["HOMEWARD_ENGINE_TOKEN"], !token.isEmpty
else {
    FileHandle.standardError.write(Data("usage: HOMEWARD_ENGINE_TOKEN=… \"Homeward Engine\" <model folder> <context>\n".utf8))
    exit(EX_USAGE)
}

Thread.detachNewThread {
    while let input = try? FileHandle.standardInput.read(upToCount: 1), !input.isEmpty {}
    exit(EX_OK)
}

Task {
    do {
        let model = try await LocalModel(folder: URL(filePath: arguments[1]), context: context)
        try await ReplyServer(model: model, token: token).run()
    } catch {
        report("The engine could not start: \(error)")
        exit(EX_UNAVAILABLE)
    }
}

dispatchMain()
