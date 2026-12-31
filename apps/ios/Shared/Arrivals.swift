import Foundation
import UserNotifications

/// A file that came in from the share sheet and has not been opened yet.
public struct Arrival: Codable, Equatable, Sendable {
    /// Where it is inside My documents ("Report.pdf", "Contracts/Report.pdf").
    public var path: String
    public var date: Date

    public init(path: String, date: Date) {
        self.path = path
        self.date = date
    }
}

/// What is under "Just added": the shared files not opened yet, newest
/// first, in a small JSON file of the shared container. A damaged file reads
/// as an empty list: the documents themselves are in My documents either way.
public struct ArrivalsStore: Sendable {
    public let fileURL: URL
    /// More than anyone shares before opening one; keeps the list small.
    public static let maxEntries = 200

    public init(fileURL: URL = AppGroup.containerURL.appending(path: "arrivals.json")) {
        self.fileURL = fileURL
    }

    public func load() -> [Arrival] {
        guard let data = try? Data(contentsOf: fileURL),
              let list = try? JSONDecoder().decode([Arrival].self, from: data) else { return [] }
        return Array(list.filter { !$0.path.isEmpty }.prefix(Self.maxEntries))
    }

    public func save(_ arrivals: [Arrival]) {
        AppGroup.ensure(fileURL.deletingLastPathComponent())
        guard let data = try? JSONEncoder().encode(Array(arrivals.prefix(Self.maxEntries))) else { return }
        try? data.write(to: fileURL, options: .atomic)
    }

    public func clear() {
        try? FileManager.default.removeItem(at: fileURL)
    }
}

/// The Inbox the share extension fills and the app empties.
public enum ShareInbox {
    /// Puts a shared file in the Inbox under a name that is free. It is
    /// copied under a hidden name first and then renamed, because the app
    /// may come to the front while a big file is still being copied, and
    /// must not take half of it. Its date becomes now: a PDF keeps the date
    /// it was made, and the Library, newest first, showed a file shared a
    /// second ago far down among the old ones (the owner, 2026-12-31).
    @discardableResult
    public static func put(_ source: URL, named name: String, in inbox: URL, now: Date = .now) throws -> URL {
        let part = inbox.appending(path: ".\(UUID().uuidString).part")
        do {
            try FileManager.default.copyItem(at: source, to: part)
            stamp(part, now)
            // The app takes only visible PDFs from here, so a name without
            // the ending, or one starting with a dot, is put right first.
            var name = String(name.drop { $0 == "." })
            if (name as NSString).pathExtension.lowercased() != "pdf" { name = name.isEmpty || name.lowercased() == "pdf" ? "Document.pdf" : name + ".pdf" }
            let destination = freeName(name, in: inbox)
            try FileManager.default.moveItem(at: part, to: destination)
            return destination
        } catch {
            try? FileManager.default.removeItem(at: part)
            throw error
        }
    }

    public static func freeName(_ name: String, in folder: URL) -> URL {
        var destination = folder.appending(path: name)
        var n = 2
        while FileManager.default.fileExists(atPath: destination.path) {
            let base = (name as NSString).deletingPathExtension
            let ext = (name as NSString).pathExtension
            destination = folder.appending(path: "\(base) \(n).\(ext)")
            n += 1
        }
        return destination
    }

    public static func stamp(_ file: URL, _ date: Date) {
        try? FileManager.default.setAttributes([.modificationDate: date], ofItemAtPath: file.path)
    }

    /// The PDFs waiting, the one shared last first. Copies that never
    /// finished (the extension was ended) are cleared after a day.
    public static func waiting(in inbox: URL, now: Date = .now) -> [URL] {
        let files = (try? FileManager.default.contentsOfDirectory(at: inbox, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
        func date(_ url: URL) -> Date {
            (try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
        }
        for file in files where file.pathExtension == "part" && now.timeIntervalSince(date(file)) > 86_400 {
            try? FileManager.default.removeItem(at: file)
        }
        return files
            .filter { !$0.lastPathComponent.hasPrefix(".") && $0.pathExtension.lowercased() == "pdf" }
            .map { ($0, date($0)) }
            .sorted { $0.1 > $1.1 }
            .map(\.0)
    }
}

/// The notification after sharing, which opens ZOOD PDF when tapped: Apple
/// lets a share extension post one, and does not let it open its app. Off
/// until the person turns it on, and made on the device itself.
public enum ArrivalNotice {
    static let flag = "notifyArrivals"
    static let identifier = "app.warraq.ios.arrivals"

    public static var isOn: Bool { AppGroup.flag(flag) }

    /// Turns it on, asking the system's permission the first time. Answers
    /// whether it is on.
    public static func turnOn() async -> Bool {
        let allowed = (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])) ?? false
        AppGroup.setFlag(flag, allowed)
        return allowed
    }

    public static func turnOff() {
        AppGroup.setFlag(flag, false)
        withdraw()
    }

    /// Posted by the share extension once the files are safe in the Inbox.
    /// It names no file: it can show on a locked screen.
    public static func post(title: String, body: String) async {
        guard isOn else { return }
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        let request = UNNotificationRequest(identifier: identifier, content: content,
                                            trigger: UNTimeIntervalNotificationTrigger(timeInterval: 1, repeats: false))
        try? await UNUserNotificationCenter.current().add(request)
    }

    /// The files were taken in: the notification has nothing left to open.
    public static func withdraw() {
        let center = UNUserNotificationCenter.current()
        center.removePendingNotificationRequests(withIdentifiers: [identifier])
        center.removeDeliveredNotifications(withIdentifiers: [identifier])
    }
}
