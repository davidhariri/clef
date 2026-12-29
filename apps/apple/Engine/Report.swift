import Foundation

func report(_ message: String) {
    FileHandle.standardError.write(Data("Engine: \(message)\n".utf8))
}
