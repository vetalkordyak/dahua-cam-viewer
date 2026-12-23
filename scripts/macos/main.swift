// Mac shell of the program: an icon in the Dock that lives as long as the server.
// The video window itself belongs to the browser.
import AppKit

final class App: NSObject, NSApplicationDelegate {
    let dir = Bundle.main.resourceURL!.appendingPathComponent("app")
    var server: Process?

    func launch(_ extra: [String]) throws -> Process {
        let p = Process()
        p.executableURL = dir.appendingPathComponent("node")
        p.arguments = [dir.appendingPathComponent("scripts/launch.mjs").path] + extra + CommandLine.arguments.dropFirst().filter { $0.hasPrefix("--no-") }
        try p.run()
        return p
    }
    func applicationDidFinishLaunching(_ n: Notification) {
        let menu = NSMenu(), item = NSMenuItem(), sub = NSMenu()
        sub.addItem(withTitle: "Quit Cameras", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        item.submenu = sub
        menu.addItem(item)
        NSApp.mainMenu = menu
        do {
            server = try launch(["--foreground"])
            server!.terminationHandler = { _ in DispatchQueue.main.async { NSApp.terminate(nil) } } // the last window was closed
        } catch {
            NSAlert(error: error).runModal()
            NSApp.terminate(nil)
        }
    }
    // Click on the Dock icon or a second start: show the window again.
    func applicationShouldHandleReopen(_ a: NSApplication, hasVisibleWindows: Bool) -> Bool {
        _ = try? launch([])
        return false
    }
    func applicationWillTerminate(_ n: Notification) {
        if let s = server, s.isRunning { s.terminate() }
    }
}

let app = NSApplication.shared, delegate = App()
app.delegate = delegate
app.setActivationPolicy(.regular)
signal(SIGTERM, SIG_IGN) // stop the server too
let term = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
term.setEventHandler { NSApp.terminate(nil) }
term.resume()
app.run()
