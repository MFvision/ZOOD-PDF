import AVFoundation
import MediaPlayer
import Observation
import PDFKit
import SwiftUI
import WarraqCore

/// Reads the document aloud with the system's voices: sentence by sentence
/// from the core's logical-order text (so Arabic is read as it is read),
/// the sentence being spoken highlighted on the page, on to the next page
/// when one ends, and on with the screen locked (a playback audio session,
/// and the Lock Screen's play, pause, next and previous).
@MainActor @Observable
final class ReadAloudController: NSObject {
    enum State: Equatable {
        case idle
        case loading
        case playing
        case paused
    }

    private(set) var state: State = .idle
    /// The page being read, zero-based.
    private(set) var page = 0
    private(set) var sentences: [SpokenSentence] = []
    private(set) var index = 0
    private(set) var documentName = ""
    /// The last thing that went wrong, shown once.
    var error: LocalizedStringKey?
    var rate: Float = SpeechVoices.rate {
        didSet {
            SpeechVoices.rate = rate
            // A new rate takes effect from the next sentence: the current
            // utterance is restarted with it.
            if state == .playing { restartCurrent() }
        }
    }

    private let synthesizer = AVSpeechSynthesizer()
    private weak var model: DocumentModel?
    private weak var pdfView: PDFView?
    private var highlights: [(page: PDFPage, annotation: PDFAnnotation)] = []
    private var remoteCommandsSet = false
    /// Set while an utterance is being replaced (a new rate, a skip), so its
    /// cancellation does not read as the end of the sentence.
    private var replacing = false
    private var loadTask: Task<Void, Never>?
    /// Something was read since Start: the end of the file is then the end,
    /// and not "nothing to read".
    private var heard = false
    /// Between two pages: the sentences are still those of the page left.
    private var turning = false
    /// Paused by a call or another app, not by the person.
    private var interrupted = false

    override init() {
        super.init()
        synthesizer.delegate = self
        synthesizer.usesApplicationAudioSession = true
        // A call or another app takes the sound, or the headphones are pulled
        // out: it is paused, and goes on after a call when the system says so.
        // The bar went on saying it was playing.
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(soundTaken), name: AVAudioSession.interruptionNotification, object: nil)
        center.addObserver(self, selector: #selector(outputChanged), name: AVAudioSession.routeChangeNotification, object: nil)
    }

    @objc nonisolated private func soundTaken(_ note: Notification) {
        guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
        let options = AVAudioSession.InterruptionOptions(rawValue: note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0)
        let goOn = options.contains(.shouldResume)
        Task { @MainActor [weak self] in
            guard let self else { return }
            if type == .began {
                self.interrupted = self.state == .playing
                self.pause()
            } else {
                if self.interrupted, goOn {
                    try? AVAudioSession.sharedInstance().setActive(true)
                    self.resume()
                }
                self.interrupted = false
            }
        }
    }

    @objc nonisolated private func outputChanged(_ note: Notification) {
        guard let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
              AVAudioSession.RouteChangeReason(rawValue: raw) == .oldDeviceUnavailable else { return }
        Task { @MainActor [weak self] in self?.pause() }
    }

    var isActive: Bool { state != .idle }
    var currentSentence: SpokenSentence? {
        sentences.indices.contains(index) ? sentences[index] : nil
    }

    /// The PDFKit view the highlight is drawn in and the pages turned in.
    func attach(_ view: PDFView) {
        pdfView = view
    }

    // MARK: - Control

    /// Starts reading `model` from `page`, from the beginning of the page.
    func start(_ model: DocumentModel, from page: Int) {
        stop()
        self.model = model
        documentName = model.name
        heard = false
        self.page = max(0, min(page, max(model.pageCount - 1, 0)))
        state = .loading
        setUpAudioSession()
        setUpRemoteCommands()
        loadTask = Task { [weak self] in
            await self?.load(page: self?.page ?? 0)
        }
    }

    func pause() {
        guard state == .playing else { return }
        synthesizer.pauseSpeaking(at: .word)
        state = .paused
        updateNowPlaying()
    }

    func resume() {
        guard state == .paused else { return }
        if synthesizer.isPaused {
            synthesizer.continueSpeaking()
        } else if !turning {
            speakCurrent()
        }
        state = .playing
        updateNowPlaying()
    }

    func togglePlayPause() {
        switch state {
        case .playing: pause()
        case .paused: resume()
        default: break
        }
    }

    func stop() {
        loadTask?.cancel()
        loadTask = nil
        turning = false
        replacing = true
        synthesizer.stopSpeaking(at: .immediate)
        replacing = false
        clearHighlight()
        sentences = []
        index = 0
        state = .idle
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    /// The next sentence, or the next page's first.
    func next() {
        guard isActive else { return }
        if index + 1 < sentences.count {
            index += 1
            restartCurrent()
        } else {
            advancePage()
        }
    }

    /// The sentence before, or the previous page's last.
    func previous() {
        guard isActive else { return }
        if index > 0 {
            loadTask?.cancel()
            turning = false
            index -= 1
            restartCurrent()
        } else if page > 0 {
            turn(to: page - 1, fromEnd: true)
        }
    }

    // MARK: - Reading

    /// Goes to `first` and reads it: its lines from the core, cut into
    /// sentences, or, on a page with no text (a scan), the words read off its
    /// picture. A page with no words at all is passed over. A scan between
    /// pages with text was passed over too, and nothing said so; and a file
    /// whose last page is blank ended with "There is no text to read" after
    /// it had been read (2026-12-31).
    private func load(page first: Int, fromEnd: Bool = false) async {
        guard let model, let core = model.engine else {
            stop()
            return
        }
        let hint = model.isRightToLeft ? "ar" : nil
        var page = first
        var step = fromEnd ? -1 : 1
        while true {
            if page < 0 {
                // Nothing to read before: back to the page it came from.
                step = 1
                page = first + 1
            }
            guard page < model.pageCount else { break }
            let lines = (try? await core.textLines(page: page)) ?? []
            if Task.isCancelled { return }
            var found = SentenceMap.sentences(of: lines, hint: hint)
            if found.isEmpty {
                found = await recognizedSentences(page: page, core: core)
                if Task.isCancelled { return }
            }
            guard found.isEmpty else {
                heard = true
                turning = false
                sentences = found
                self.page = page
                index = step < 0 ? found.count - 1 : 0
                showPage()
                // Paused, also while the page was read off its picture: it
                // stays so.
                if state != .paused {
                    state = .playing
                    speakCurrent()
                } else {
                    state = .paused
                    highlightCurrent()
                    updateNowPlaying()
                }
                return
            }
            page += step
        }
        if !heard { error = "There is no text to read. Scan & OCR can add some." }
        stop()
    }

    /// The page's words read off its picture (Vision, on the device), as
    /// sentences without boxes: the file is not changed, so there is nothing
    /// on the page to highlight.
    private func recognizedSentences(page: Int, core: Core) async -> [SpokenSentence] {
        guard let rendered = try? await core.renderPage(page, scale: LibraryIndexer.Limits.renderScale),
              let image = LibraryIndexer.Worker.cgImage(from: rendered),
              let words = try? await PageOCR.reader.read(image, languages: PageOCR.languages) else { return [] }
        return PageOCR.lines(of: words).map { line in
            SpokenSentence(text: line, language: TextRecognizer.readsRightToLeft(line) ? "ar" : "en", rects: [])
        }
    }

    private func advancePage() {
        guard let model else { return stop() }
        if page + 1 < model.pageCount {
            turn(to: page + 1, fromEnd: false)
        } else {
            stop()
        }
    }

    /// Leaves the page being read for another. A scan takes a moment to be
    /// read off its picture: what was asked for before is let go of.
    private func turn(to other: Int, fromEnd: Bool) {
        loadTask?.cancel()
        turning = true
        replacing = true
        synthesizer.stopSpeaking(at: .immediate)
        replacing = false
        loadTask = Task { [weak self] in
            await self?.load(page: other, fromEnd: fromEnd)
        }
    }

    private func speakCurrent() {
        guard let sentence = currentSentence else { return advancePage() }
        highlightCurrent()
        let utterance = AVSpeechUtterance(string: sentence.text)
        utterance.voice = SpeechVoices.voice(for: sentence.language) ?? AVSpeechSynthesisVoice(language: sentence.language)
        utterance.rate = rate
        utterance.postUtteranceDelay = 0.12
        synthesizer.speak(utterance)
        updateNowPlaying()
    }

    private func restartCurrent() {
        guard !turning else { return }
        let wasPlaying = state == .playing
        replacing = true
        synthesizer.stopSpeaking(at: .immediate)
        replacing = false
        if wasPlaying {
            speakCurrent()
        } else {
            highlightCurrent()
            updateNowPlaying()
        }
    }

    // MARK: - The page

    /// The highlight over the sentence's lines: highlight annotations added
    /// to PDFKit's page for as long as the sentence is read, never saved
    /// (the document's bytes come from the core, not from PDFKit).
    private func highlightCurrent() {
        clearHighlight()
        guard let sentence = currentSentence, let pdfPage = model?.pdf?.page(at: page) else { return }
        let frame = PageSpace.Frame(page: pdfPage)
        for rect in sentence.rects {
            let bounds = PageSpace.userRect(fromStored: rect.insetBy(dx: -1, dy: -1), in: frame)
            let annotation = PDFAnnotation(bounds: bounds, forType: .highlight, withProperties: nil)
            annotation.color = UIColor.systemYellow.withAlphaComponent(0.45)
            annotation.quadrilateralPoints = [
                NSValue(cgPoint: CGPoint(x: 0, y: bounds.height)),
                NSValue(cgPoint: CGPoint(x: bounds.width, y: bounds.height)),
                NSValue(cgPoint: CGPoint(x: 0, y: 0)),
                NSValue(cgPoint: CGPoint(x: bounds.width, y: 0)),
            ]
            annotation.shouldPrint = false
            pdfPage.addAnnotation(annotation)
            highlights.append((pdfPage, annotation))
        }
        pdfView?.setNeedsDisplay()
        // Keep the sentence in view.
        if let pdfView, let first = sentence.rects.first {
            let target = PageSpace.userRect(fromStored: first, in: frame)
            let onScreen = pdfView.convert(target, from: pdfPage)
            if !pdfView.bounds.insetBy(dx: 0, dy: 40).contains(onScreen) {
                pdfView.go(to: target.insetBy(dx: -20, dy: -80), on: pdfPage)
            }
        }
    }

    private func clearHighlight() {
        for (page, annotation) in highlights {
            page.removeAnnotation(annotation)
        }
        highlights = []
        pdfView?.setNeedsDisplay()
    }

    private func showPage() {
        guard let pdfView, let pdfPage = model?.pdf?.page(at: page), pdfView.currentPage !== pdfPage else { return }
        pdfView.go(to: pdfPage)
        model?.currentPage = page
    }

    // MARK: - The audio session and the Lock Screen

    private func setUpAudioSession() {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playback, mode: .spokenAudio, options: [.duckOthers])
            try session.setActive(true)
        } catch {
            // Without the session the voice still plays while the app is up.
        }
    }

    private func setUpRemoteCommands() {
        guard !remoteCommandsSet else { return }
        remoteCommandsSet = true
        let center = MPRemoteCommandCenter.shared()
        center.playCommand.addTarget { [weak self] _ in
            MainActor.assumeIsolated { self?.resume() }
            return .success
        }
        center.pauseCommand.addTarget { [weak self] _ in
            MainActor.assumeIsolated { self?.pause() }
            return .success
        }
        center.togglePlayPauseCommand.addTarget { [weak self] _ in
            MainActor.assumeIsolated { self?.togglePlayPause() }
            return .success
        }
        center.nextTrackCommand.addTarget { [weak self] _ in
            MainActor.assumeIsolated { self?.next() }
            return .success
        }
        center.previousTrackCommand.addTarget { [weak self] _ in
            MainActor.assumeIsolated { self?.previous() }
            return .success
        }
        center.stopCommand.addTarget { [weak self] _ in
            MainActor.assumeIsolated { self?.stop() }
            return .success
        }
    }

    private func updateNowPlaying() {
        guard isActive else { return }
        let pageCount = model?.pageCount ?? 0
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: documentName,
            MPMediaItemPropertyArtist: AppName.plain,
            MPMediaItemPropertyAlbumTitle: String(localized: "Page \(page + 1) of \(pageCount)"),
            MPNowPlayingInfoPropertyPlaybackRate: state == .playing ? 1.0 : 0.0,
            MPNowPlayingInfoPropertyIsLiveStream: false,
        ]
        if !sentences.isEmpty {
            info[MPNowPlayingInfoPropertyPlaybackProgress] = Double(index) / Double(sentences.count)
        }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }
}

// The synthesizer reports on the main thread; each report is taken as
// main-actor work.
extension ReadAloudController: AVSpeechSynthesizerDelegate {
    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        MainActor.assumeIsolated {
            guard state == .playing, !replacing else { return }
            if index + 1 < sentences.count {
                index += 1
                speakCurrent()
            } else {
                advancePage()
            }
        }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        // A cancellation is one of ours (a stop, a skip, a new rate).
    }
}
