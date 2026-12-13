import Foundation
import ServiceManagement

do {
    let arguments = CommandLine.arguments
    if arguments.count == 3, arguments[1] == "mark" {
        try Data("started\n".utf8).write(to: URL(fileURLWithPath: arguments[2]), options: .atomic)
    } else {
        let service = SMAppService.agent(plistName: "agent.plist")
        switch arguments.dropFirst().first {
        case "status":
            print("SMAppService status: \(service.status)")
        case "register":
            try service.register()
            print("SMAppService registered: \(service.status)")
        case "unregister":
            try service.unregister()
            print("SMAppService unregistered: \(service.status)")
        default:
            FileHandle.standardError.write(Data("Expected status, register, unregister, or mark.\n".utf8))
            exit(EXIT_FAILURE)
        }
    }
} catch {
    FileHandle.standardError.write(Data("\(error)\n".utf8))
    exit(EXIT_FAILURE)
}
