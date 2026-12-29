#if os(macOS)
import Foundation

enum ServerProcess {
    static let argument = "--serve"

    static func run() -> Never {
        guard let keys = try? LocalServerKeys.saved() else { exit(EX_CONFIG) }

        let contents = Bundle.main.bundleURL.appending(path: "Contents")
        let server = contents.appending(path: "Resources/server").path
        let engine = contents.appending(path: "Helpers/homeward-server").path
        let models = contents.appending(path: "Helpers/Homeward Engine.app/Contents/MacOS/Homeward Engine").path
        let environment = [
            "HOMEWARD_ENGINE": models,
            "HOMEWARD_HOME": LocalServerSettings.directory.path,
            "HOMEWARD_TOKEN": keys.token,
            "HOMEWARD_PROVIDER_KEY": keys.provider,
            "HOMEWARD_SEPARATE_AGENTS": "1",
            "HOMEWARD_USER_HOME": NSHomeDirectory(),
            "HOME": NSHomeDirectory(),
            "USER": NSUserName(),
            "LANG": "en_US.UTF-8",
            "TMPDIR": NSTemporaryDirectory(),
            "PATH": "/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
        ]

        openLog()
        chdir(server)
        let arguments = [engine, "--no-env-file", "--no-install", "\(server)/main.js"]
        execve(engine, strings(arguments), strings(environment.map { "\($0)=\($1)" }))
        exit(EX_UNAVAILABLE)
    }

    private static func openLog() {
        try? FileManager.default.createDirectory(at: LogReport.directory, withIntermediateDirectories: true)
        let path = LogReport.serverLog.path
        var info = stat()
        if stat(path, &info) == 0, info.st_size > 1_000_000 { rename(path, LogReport.previousServerLog.path) }

        let log = open(path, O_WRONLY | O_CREAT | O_APPEND, 0o600)
        guard log >= 0 else { return }

        dup2(log, STDOUT_FILENO)
        dup2(log, STDERR_FILENO)
        close(log)
    }

    private static func strings(_ values: [String]) -> [UnsafeMutablePointer<CChar>?] {
        values.map { strdup($0) } + [nil]
    }
}
#endif
