import CryptoKit
import Foundation
import UIKit
import UniformTypeIdentifiers
import Capacitor

@objc(StatocystPlugin)
public class StatocystPlugin: CAPPlugin, CAPBridgedPlugin, UIDocumentPickerDelegate {
    public let identifier = "StatocystPlugin"
    public let jsName = "Statocyst"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "listTracks", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "reanalyzeArtwork", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "removeTrack", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "libraryStats", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "playbackUrl", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "radio", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setQuality", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setQueue", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "play", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pause", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "skipNext", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "skipPrevious", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "playEntry", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "seekTo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setShuffle", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setRepeat", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setVolume", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setRate", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getPlaybackState", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setPresentation", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "showVideo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "hideVideo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "attachVideo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "detachVideo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startPictureInPicture", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopPictureInPicture", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getVideoCapabilities", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "attachVideoSurface", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "updateVideoSurface", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "detachVideoSurface", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "enterPictureInPicture", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setDownloadPolicy", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "networkOnline", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "dbCount", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "downloadTrack", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "enqueueDownloads", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelDownloads", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "retryFailedDownloads", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "dismissDownloads", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getDownloadQueue", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "removeDownload", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "listDownloads", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "downloadStats", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cacheStats", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cacheClear", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cacheReconcile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "prefetchTracks", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pickFiles", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pickFolder", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "importPaths", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelImport", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saveSession", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "listSessions", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getSession", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "removeSession", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearSession", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "removeServerData", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "discoverServer", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "login", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "syncCatalog", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getBrowseAccess", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setBrowseAllowed", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getUserState", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "syncUserState", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "validateSession", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "initiateQuickConnect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pollQuickConnect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "loginWithQuickConnect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "appInfo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "diagnostics", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "healthChecks", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "exportSupportBundle", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getExternalArtwork", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setExternalArtwork", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "fetchPodcastText", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "fetchPodcastSideDocument", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cachePodcastArtwork", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "listPodcastFeeds", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "listPodcastEpisodes", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getPodcastEpisode", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "savePodcastFeed", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "updatePodcastFeed", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "removePodcastFeed", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setPodcastEpisodePlayed", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "podcastDirectoryStatus", returnType: CAPPluginReturnPromise)
    ]

    private let db = StatocystDatabase.shared
    private let downloads = DownloadManager()
    private let cache = MediaCache()
    private let importer = LibraryImporter()
    private let playback = PlaybackManager.shared
    private let podcasts = PodcastRepository.shared
    private let podcastTransport = PodcastTransport(userAgent: "Statocyst/2.1.1 (iOS)")
    private let ioQueue = DispatchQueue(label: "com.hopefulaspirationsindustries.statocyst.plugin-io", qos: .userInitiated, attributes: .concurrent)

    private var downloadQueueListenerId: UUID?
    private var wasDownloadsFinished = false
    private var importCancelled = false
    private var pendingPickerCall: CAPPluginCall?
    private var pendingPickerIsFolder = false
    private var lifecycleObserverRegistered = false

    private static let DEFAULT_CACHE_BUDGET: Int64 = 2 * 1024 * 1024 * 1024
    private static let USER_STATE_SEEDED_KEY = "statocyst.user_state_seeded"
    private static let recentDateFormatter: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()

    public override func load() {
        super.load()
        LocalMediaServer.start()

        downloadQueueListenerId = DownloadCenter.shared.addListener { [weak self] snapshot in
            guard let self = self else { return }
            let payload = self.queueSnapshotDict(snapshot)
            // The center publishes from worker and URLSession delegate threads.
            DispatchQueue.main.async { [weak self] in
                guard let self = self else { return }
                self.emit("downloadQueue", payload)
                if snapshot.finished && !self.wasDownloadsFinished {
                    self.notifyCacheChanged()
                }
                self.wasDownloadsFinished = snapshot.finished
            }
        }

        if !lifecycleObserverRegistered {
            NotificationCenter.default.addObserver(
                self,
                selector: #selector(handleAppDidBecomeActive(_:)),
                name: UIApplication.didBecomeActiveNotification,
                object: nil
            )
            lifecycleObserverRegistered = true
        }
        // A cold launch and a return from suspension both rebuild pending work from
        // the durable queue; the background session reconnects on the same call.
        DownloadCenter.shared.restorePending()

        playback.onStateChanged = { [weak self] state in
            guard let self = self else { return }
            self.emit("playerState", self.stateDict(state))
        }
        playback.onQueueChanged = { [weak self] queue in
            guard let self = self else { return }
            self.emit("playerQueue", self.queueDict(queue))
        }
        playback.onPositionChanged = { [weak self] pos, dur in
            self?.emit("playerPosition", ["positionMs": pos, "durationMs": dur])
        }
        playback.onFavoritesChanged = { [weak self] ids in
            self?.emit("favoritesChanged", ["favorites": ids])
        }
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        if let id = downloadQueueListenerId {
            DownloadCenter.shared.removeListener(id)
        }
    }

    @objc private func handleAppDidBecomeActive(_ notification: Notification) {
        DownloadCenter.shared.restorePending()
    }

    // MARK: - Library

    @objc func listTracks(_ call: CAPPluginCall) {
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            let all = self.db.getAllMediaItems().filter { $0.mediaKind == "music" }
            let hidden = Duplicates.hiddenToKeeper(all)
            var aliases: [String: [String]] = [:]
            for (hiddenId, keeperId) in hidden {
                aliases[keeperId, default: []].append(hiddenId)
            }
            // Fold a hidden duplicate's play into the visible keeper row.
            var recentByTrack: [String: (playedAt: Int64, playCount: Int)] = [:]
            for recent in self.db.getRecentPlays(limit: 200) {
                let keeper = hidden[recent.trackId] ?? recent.trackId
                if let existing = recentByTrack[keeper], existing.playedAt >= recent.playedAt {
                    continue
                }
                recentByTrack[keeper] = (recent.playedAt, recent.playCount)
            }
            let visible = all.filter { hidden[$0.id] == nil }.map { track -> [String: Any] in
                let recent = recentByTrack[track.id]
                let playedAt = recent.map {
                    Self.recentDateFormatter.string(
                        from: Date(timeIntervalSince1970: Double($0.playedAt) / 1000)
                    )
                }
                var dict = self.trackDict(
                    track,
                    lastPlayedAt: playedAt,
                    playCount: recent?.playCount ?? 0
                )
                if let trackAliases = aliases[track.id], !trackAliases.isEmpty {
                    dict["aliases"] = trackAliases
                }
                return dict
            }
            call.resolve(["tracks": visible])
        }
    }

    @objc func reanalyzeArtwork(_ call: CAPPluginCall) {
        // iOS artwork is fetched/cached by the renderer; no engine cache to clear.
        call.resolve(["cleared": 0, "generation": 0])
    }

    @objc func removeTrack(_ call: CAPPluginCall) {
        guard let trackId = call.getString("trackId"), !trackId.isEmpty else {
            call.reject("trackId required")
            return
        }
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            if let cached = self.cache.lookup(trackId) {
                try? FileManager.default.removeItem(at: cached)
                self.db.deleteCacheEntry(trackId)
            }
            DownloadCenter.shared.cancel(trackId: trackId)
            self.downloads.remove(trackId)
            let removed = self.importer.removeTrack(trackId)
            call.resolve(["removed": removed])
        }
    }

    @objc func libraryStats(_ call: CAPPluginCall) {
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            let tracks = Duplicates.collapse(self.db.getAllMediaItems().filter { $0.mediaKind == "music" })
            let duration = tracks.reduce(Int64(0)) { $0 + $1.durationMs }
            let albums = Set(tracks.map { $0.album }).count
            let artists = Set(tracks.map { $0.artist }).count
            let missing = tracks.filter { $0.missing }.count
            call.resolve([
                "tracks": tracks.count,
                "albums": albums,
                "artists": artists,
                "durationMs": duration,
                "missing": missing
            ])
        }
    }

    // MARK: - Playback & Radio

    @objc func playbackUrl(_ call: CAPPluginCall) {
        guard let trackId = call.getString("trackId"), !trackId.isEmpty else {
            call.reject("trackId required")
            return
        }
        let budget = int64Param(call, "budgetBytes") ?? Self.DEFAULT_CACHE_BUDGET
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            let resolved = self.playback.resolvePlaybackURL(trackId: trackId, budgetBytes: budget)
            call.resolve([
                "url": resolved.url as Any,
                "local": resolved.isLocal
            ])
        }
    }

    @objc func radio(_ call: CAPPluginCall) {
        guard let trackId = call.getString("trackId"), !trackId.isEmpty else {
            call.reject("trackId required")
            return
        }
        let limit = min(200, max(1, call.getInt("limit") ?? 50))
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            guard let result = RadioBuilder(db: self.db).build(seedId: trackId, limit: limit) else {
                call.reject("Track not found")
                return
            }
            call.resolve([
                "trackIds": result.trackIds,
                "source": result.source
            ])
        }
    }

    @objc func setQuality(_ call: CAPPluginCall) {
        let q = call.getString("quality") ?? "lossless"
        DispatchQueue.main.async { [weak self] in
            self?.playback.setQuality(q)
            call.resolve()
        }
    }

    @objc func setQueue(_ call: CAPPluginCall) {
        let rawEntries = call.getArray("entries", JSObject.self) ?? []
        let slots: [PlaybackQueueSlot] = rawEntries.compactMap { obj in
            guard let entryId = obj["entryId"] as? String,
                  let trackId = obj["trackId"] as? String else { return nil }
            return PlaybackQueueSlot(entryId: entryId, trackId: trackId)
        }
        let currentEntryId = call.getString("currentEntryId")
        let startPositionMs = int64Param(call, "startPositionMs") ?? 0
        let play = call.getBool("play") ?? false
        let keepCurrent = call.getBool("keepCurrent") ?? false
        let budget = int64Param(call, "cacheBudgetBytes")
        let quality = call.getString("quality")

        DispatchQueue.main.async { [weak self] in
            self?.playback.setQueue(
                newEntries: slots,
                currentEntryId: currentEntryId,
                startPositionMs: startPositionMs,
                playImmediately: play,
                keepCurrent: keepCurrent,
                cacheBudgetBytes: budget,
                quality: quality
            )
            call.resolve()
        }
    }

    @objc func play(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            self?.playback.play()
            call.resolve()
        }
    }

    @objc func pause(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            self?.playback.pause()
            call.resolve()
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            self?.playback.stop()
            call.resolve()
        }
    }

    @objc func skipNext(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            self?.playback.skipNext()
            call.resolve()
        }
    }

    @objc func skipPrevious(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            self?.playback.skipPrevious()
            call.resolve()
        }
    }

    @objc func playEntry(_ call: CAPPluginCall) {
        guard let entryId = call.getString("entryId"), !entryId.isEmpty else {
            call.reject("entryId required")
            return
        }
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            if self.playback.playEntry(entryId: entryId) {
                call.resolve()
            } else {
                call.reject("entry not found")
            }
        }
    }

    @objc func seekTo(_ call: CAPPluginCall) {
        let positionMs = int64Param(call, "positionMs") ?? 0
        DispatchQueue.main.async { [weak self] in
            self?.playback.seekTo(positionMs: positionMs)
            call.resolve()
        }
    }

    @objc func setShuffle(_ call: CAPPluginCall) {
        let enabled = call.getBool("enabled") ?? false
        DispatchQueue.main.async { [weak self] in
            self?.playback.setShuffle(enabled)
            call.resolve()
        }
    }

    @objc func setRepeat(_ call: CAPPluginCall) {
        let mode = call.getString("mode") ?? "off"
        DispatchQueue.main.async { [weak self] in
            self?.playback.setRepeat(mode)
            call.resolve()
        }
    }

    @objc func setVolume(_ call: CAPPluginCall) {
        let volume = call.getFloat("volume") ?? 1.0
        let muted = call.getBool("muted") ?? false
        DispatchQueue.main.async { [weak self] in
            self?.playback.setVolume(volume: volume, muted: muted)
            call.resolve()
        }
    }

    @objc func getPlaybackState(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            let current = self.playback.getPlaybackState()
            call.resolve([
                "state": self.stateDict(current.state),
                "queue": self.queueDict(current.queue)
            ])
        }
    }

    @objc func setRate(_ call: CAPPluginCall) {
        let rate = call.getDouble("rate") ?? 1.0
        DispatchQueue.main.async { [weak self] in
            self?.playback.setRate(rate)
            call.resolve()
        }
    }

    // MARK: - Video presentation (MVP-6)

    @objc func setPresentation(_ call: CAPPluginCall) {
        let mode = call.getString("mode") ?? "audio-only"
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            let presentation = self.playback.setPresentation(mode: mode)
            call.resolve([
                "presentation": presentation,
                "mediaForm": self.playback.currentMediaForm(),
                "videoSupported": self.playback.pictureInPictureSupported()
            ])
        }
    }

    @objc func showVideo(_ call: CAPPluginCall) {
        presentVideo(call)
    }

    /// Presenting the native surface is the only "attach" the plugin exposes; the
    /// WebView cannot hand a UIView to the native side. No second player is created.
    @objc func attachVideo(_ call: CAPPluginCall) {
        presentVideo(call)
    }

    // Android-named aliases used by the web layer. iOS presents a native full-screen
    // video surface, so the bounds argument is ignored.
    @objc func attachVideoSurface(_ call: CAPPluginCall) {
        presentVideo(call)
    }

    /// The native surface is not inline, so there is nothing to reposition; resolve with
    /// the current presentation and never re-present on scroll/resize.
    @objc func updateVideoSurface(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            call.resolve(["presentation": self.playback.requestedPresentation()])
        }
    }

    @objc func detachVideoSurface(_ call: CAPPluginCall) {
        detachVideo(call)
    }

    /// Android shape: `entered` plus `supported` and an optional `reason`.
    @objc func enterPictureInPicture(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            let supported = self.playback.pictureInPictureSupported()
            let started = supported && self.playback.startPictureInPicture()
            let reason: Any = !supported
                ? "This device does not support picture-in-picture"
                : (started ? NSNull() as Any : "Picture-in-picture could not be started" as Any)
            call.resolve([
                "entered": started,
                "supported": supported,
                "reason": reason
            ])
        }
    }

    @objc func hideVideo(_ call: CAPPluginCall) {
        detachVideo(call)
    }

    @objc func detachVideo(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            _ = self.playback.setPresentation(mode: "audio-only")
            call.resolve([
                "attached": false,
                "presentation": self.playback.requestedPresentation()
            ])
        }
    }

    @objc func startPictureInPicture(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            let supported = self.playback.pictureInPictureSupported()
            let started = supported && self.playback.startPictureInPicture()
            call.resolve([
                "supported": supported,
                "started": started,
                "active": self.playback.pictureInPictureActive()
            ])
        }
    }

    @objc func stopPictureInPicture(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.playback.stopPictureInPicture()
            call.resolve(["active": self.playback.pictureInPictureActive()])
        }
    }

    @objc func getVideoCapabilities(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            let form = self.playback.currentMediaForm()
            call.resolve([
                "supported": self.playback.pictureInPictureSupported(),
                "active": self.playback.pictureInPictureActive(),
                "mediaForm": form,
                "presentation": self.playback.requestedPresentation(),
                "hasVideo": self.playback.currentHasVideo()
            ])
        }
    }

    private func presentVideo(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            guard let presenter = self.bridge?.viewController else {
                call.resolve(["attached": false, "error": "VIDEO_UNAVAILABLE"])
                return
            }
            let attached = self.playback.presentVideoSurface(from: presenter)
            let errorValue: Any = attached ? NSNull() as Any : "VIDEO_UNAVAILABLE" as Any
            call.resolve([
                "attached": attached,
                "presentation": self.playback.requestedPresentation(),
                "error": errorValue
            ])
        }
    }

    // MARK: - Podcasts

    @objc func fetchPodcastText(_ call: CAPPluginCall) {
        guard let url = call.getString("url"), !url.isEmpty else {
            call.reject("url required")
            return
        }
        let allowLocal = call.getBool("allowLocalNetwork") ?? false
        let etag = call.getString("etag")
        let lastModified = call.getString("lastModified")
        let allowHtml = call.getBool("allowHtml") ?? true
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            do {
                let result = try self.podcastTransport.fetchText(
                    url,
                    allowLocalNetwork: allowLocal,
                    etag: etag,
                    lastModified: lastModified,
                    allowHtml: allowHtml
                )
                call.resolve([
                    "status": result.status,
                    "finalUrl": result.finalUrl,
                    "body": Self.orNull(result.body),
                    "contentType": Self.orNull(result.contentType),
                    "etag": Self.orNull(result.etag),
                    "lastModified": Self.orNull(result.lastModified)
                ])
            } catch {
                call.reject("Podcast fetch failed: \(error)")
            }
        }
    }

    /// Chapters (1 MB) and transcripts (5 MB): public http(s) only, 15 s timeout.
    @objc func fetchPodcastSideDocument(_ call: CAPPluginCall) {
        guard let url = call.getString("url"), !url.isEmpty else {
            call.reject("url required")
            return
        }
        let allowLocal = call.getBool("allowLocalNetwork") ?? false
        let limit = call.getString("kind") == "transcript" ? 5 * 1024 * 1024 : 1024 * 1024
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            do {
                let result = try self.podcastTransport.fetchSideDocument(
                    url,
                    allowLocalNetwork: allowLocal,
                    maxBytes: limit
                )
                call.resolve([
                    "finalUrl": result.finalUrl,
                    "body": Self.orNull(result.body),
                    "contentType": Self.orNull(result.contentType)
                ])
            } catch {
                call.reject("Podcast fetch failed: \(error)")
            }
        }
    }

    @objc func cachePodcastArtwork(_ call: CAPPluginCall) {
        guard let url = call.getString("url"), !url.isEmpty else {
            call.reject("url required")
            return
        }
        let allowLocal = call.getBool("allowLocalNetwork") ?? false
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            guard let data = self.podcastTransport.fetchImage(url, allowLocalNetwork: allowLocal) else {
                call.resolve(["path": NSNull(), "url": NSNull()])
                return
            }
            let directory = StatocystDatabase.appDataDirectory()
                .appendingPathComponent("podcast-art", isDirectory: true)
            try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            let hash = SHA256.hash(data: Data(url.utf8))
                .map { String(format: "%02x", $0) }
                .joined()
            let ext = Self.imageExtension(url)
            let file = directory.appendingPathComponent("podcast-\(hash).\(ext)")
            do {
                try data.write(to: file, options: .atomic)
                call.resolve([
                    "path": file.path,
                    "url": Self.orNull(LocalMediaServer.localUri(for: file))
                ])
            } catch {
                call.resolve(["path": NSNull(), "url": NSNull()])
            }
        }
    }

    @objc func listPodcastFeeds(_ call: CAPPluginCall) {
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            call.resolve(["feeds": self.podcasts.listFeeds().map { self.feedDict($0) }])
        }
    }

    @objc func listPodcastEpisodes(_ call: CAPPluginCall) {
        guard let feedId = call.getString("feedId"), !feedId.isEmpty else {
            call.reject("feedId required")
            return
        }
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            call.resolve(["episodes": self.podcasts.listEpisodes(feedId: feedId).map { self.episodeDict($0) }])
        }
    }

    @objc func getPodcastEpisode(_ call: CAPPluginCall) {
        guard let id = call.getString("episodeId"), !id.isEmpty else {
            call.reject("episodeId required")
            return
        }
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            let episode = self.podcasts.getEpisode(id: id)
            call.resolve(["episode": Self.orNull(episode.map { self.episodeDict($0) })])
        }
    }

    @objc func savePodcastFeed(_ call: CAPPluginCall) {
        guard let feedJson = call.getString("feedJson"),
              let feed = Self.jsonObject(feedJson) else {
            call.reject("feedJson required")
            return
        }
        let episodes = (call.getString("episodesJson").flatMap { Self.jsonArray($0) } ?? [])
            .compactMap { $0 as? [String: Any] }
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            guard let record = self.podcasts.saveFeed(feedJson: feed, episodes: episodes) else {
                call.reject("Could not save the podcast feed")
                return
            }
            call.resolve(["feed": self.feedDict(record)])
        }
    }

    @objc func updatePodcastFeed(_ call: CAPPluginCall) {
        guard let feedId = call.getString("feedId"), !feedId.isEmpty,
              let patchJson = call.getString("patchJson"),
              let patch = Self.jsonObject(patchJson) else {
            call.reject("feedId and patchJson required")
            return
        }
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            let record = self.podcasts.updateFeed(id: feedId, patch: patch)
            call.resolve(["feed": Self.orNull(record.map { self.feedDict($0) })])
        }
    }

    @objc func removePodcastFeed(_ call: CAPPluginCall) {
        guard let feedId = call.getString("feedId"), !feedId.isEmpty else {
            call.reject("feedId required")
            return
        }
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            call.resolve(["removed": self.podcasts.removeFeed(id: feedId)])
        }
    }

    @objc func setPodcastEpisodePlayed(_ call: CAPPluginCall) {
        guard let id = call.getString("episodeId"), !id.isEmpty else {
            call.reject("episodeId required")
            return
        }
        let played = call.getBool("played") ?? false
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            let episode = self.podcasts.setPlayed(id: id, played: played)
            call.resolve(["episode": Self.orNull(episode.map { self.episodeDict($0) })])
        }
    }

    @objc func podcastDirectoryStatus(_ call: CAPPluginCall) {
        call.resolve([
            "configured": true,
            "provider": "multiple",
            "providers": ["apple", "fyyd"]
        ])
    }

    private func feedDict(_ record: PodcastFeedRecord) -> [String: Any] {
        let feed = record.feed
        let categories = feed.categoriesJson.flatMap { Self.jsonArray($0) }?.compactMap { $0 as? String } ?? []
        return [
            "id": feed.id,
            "feedUrl": feed.feedUrl,
            "siteUrl": Self.orNull(feed.siteUrl),
            "title": feed.title,
            "author": Self.orNull(feed.author),
            "descriptionText": Self.orNull(feed.descriptionText),
            "imageUrl": Self.orNull(feed.imageUrl),
            "artworkUrl": Self.orNull(feed.artworkPath.flatMap { LocalMediaServer.localUri(for: URL(fileURLWithPath: $0)) }),
            "language": Self.orNull(feed.language),
            "explicit": feed.explicit,
            "categories": categories,
            "subscribed": feed.subscribed,
            "refreshIntervalMinutes": feed.refreshIntervalMinutes,
            "defaultMediaForm": StatocystDatabase.normalizedMediaForm(feed.defaultMediaForm),
            "defaultSpeed": feed.defaultSpeed,
            "skipIntroSeconds": feed.skipIntroSeconds,
            "skipOutroSeconds": feed.skipOutroSeconds,
            "autoQueue": feed.autoQueue,
            "episodeSort": feed.episodeSort,
            "lastFetchedAt": Self.orNull(feed.lastFetchedAt),
            "lastSuccessAt": Self.orNull(feed.lastSuccessAt),
            "etag": Self.orNull(feed.etag),
            "lastModified": Self.orNull(feed.lastModified),
            "fetchError": Self.orNull(feed.fetchError),
            "unplayedCount": record.unplayed,
            "newEpisodeCount": record.newEpisodes
        ]
    }

    private func episodeDict(_ record: PodcastEpisodeRecord) -> [String: Any] {
        let episode = record.episode
        var dict = trackDict(record.media)
        dict["episodeId"] = episode.id
        dict["feedId"] = episode.feedId
        dict["feedTitle"] = record.feedTitle
        dict["guid"] = episode.guid
        dict["descriptionText"] = Self.orNull(episode.descriptionText)
        dict["links"] = episode.linksJson.flatMap { Self.jsonArray($0) } ?? []
        dict["link"] = Self.orNull(episode.link)
        dict["publishedAt"] = Self.orNull(episode.publishedAt)
        dict["seasonNo"] = Self.orNull(episode.seasonNo)
        dict["episodeNo"] = Self.orNull(episode.episodeNo)
        dict["episodeType"] = Self.orNull(episode.episodeType)
        dict["explicit"] = episode.explicit
        dict["enclosureUrl"] = episode.enclosureUrl
        dict["enclosureType"] = Self.orNull(episode.enclosureType)
        dict["chaptersUrl"] = Self.orNull(episode.chaptersUrl)
        dict["transcriptUrl"] = Self.orNull(episode.transcriptUrl)
        dict["transcriptType"] = Self.orNull(episode.transcriptType)
        dict["mediaForm"] = StatocystDatabase.normalizedMediaForm(episode.mediaForm)
        dict["alternates"] = Self.alternatesForWire(episode.alternatesJson)
        dict["posterUrl"] = Self.orNull(episode.posterUrl)
        dict["videoWidth"] = Self.orNull(episode.videoWidth)
        dict["videoHeight"] = Self.orNull(episode.videoHeight)
        dict["playbackSpeed"] = Self.orNull(episode.playbackSpeed)
        dict["resumePositionMs"] = episode.resumePositionMs
        dict["played"] = episode.played
        dict["completed"] = episode.completed
        dict["playCount"] = episode.playCount
        dict["lastPlayedAt"] = Self.orNull(episode.lastPlayedAt)
        return dict
    }

    private static func orNull<T>(_ value: T?) -> Any {
        return value.map { $0 as Any } ?? NSNull()
    }

    private static func imageExtension(_ url: String) -> String {
        let ext = URL(string: url)?.pathExtension.lowercased() ?? ""
        return ["jpg", "jpeg", "png", "webp", "gif"].contains(ext) ? ext : "jpg"
    }

    /// Bounded wire form of `alternates_json`; malformed rows read as an empty list.
    private static func alternatesForWire(_ text: String?) -> [[String: Any]] {
        guard let text = text,
              let data = text.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data),
              let raw = object as? [Any] else { return [] }
        return raw.prefix(8).compactMap { entry -> [String: Any]? in
            guard let dict = entry as? [String: Any],
                  let url = dict["url"] as? String,
                  let form = dict["form"] as? String else { return nil }
            return [
                "url": url,
                "type": Self.orNull(dict["type"] as? String),
                "form": form == "video" ? "video" : "audio",
                "lengthBytes": Self.orNull((dict["lengthBytes"] as? NSNumber)?.int64Value),
                "width": Self.orNull((dict["width"] as? NSNumber)?.intValue),
                "height": Self.orNull((dict["height"] as? NSNumber)?.intValue),
                "bitrate": Self.orNull((dict["bitrate"] as? NSNumber)?.intValue)
            ]
        }
    }

    private static func jsonObject(_ text: String) -> [String: Any]? {
        guard let data = text.data(using: .utf8),
              let value = try? JSONSerialization.jsonObject(with: data) else { return nil }
        return value as? [String: Any]
    }

    private static func jsonArray(_ text: String) -> [Any]? {
        guard let data = text.data(using: .utf8),
              let value = try? JSONSerialization.jsonObject(with: data) else { return nil }
        return value as? [Any]
    }

    @objc func dbCount(_ call: CAPPluginCall) {
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            call.resolve(["count": self.db.mediaItemCount()])
        }
    }

    // MARK: - Downloads & Rolling Cache

    @objc func downloadTrack(_ call: CAPPluginCall) {
        guard let trackId = call.getString("trackId"), !trackId.isEmpty else {
            call.reject("trackId required")
            return
        }
        let variant = DownloadVariant(rawValue: call.getString("variant") ?? "") ?? .original
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            do {
                let outcome = try self.downloads.download(trackId: trackId, variant: variant) { received, total, done, err in
                    self.emit("downloadProgress", [
                        "trackId": trackId,
                        "variant": variant.rawValue,
                        "receivedBytes": received,
                        "totalBytes": total as Any,
                        "done": done,
                        "error": err as Any
                    ])
                }
                call.resolve(self.downloadSummaryDict(outcome.entity, variant: outcome.variant))
                self.notifyCacheChanged()
            } catch {
                self.emit("downloadProgress", [
                    "trackId": trackId,
                    "variant": variant.rawValue,
                    "receivedBytes": 0,
                    "totalBytes": NSNull(),
                    "done": true,
                    "error": error.localizedDescription
                ])
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc func enqueueDownloads(_ call: CAPPluginCall) {
        let items = call.getArray("items", JSObject.self) ?? []
        var requests: [(trackId: String, variant: DownloadVariant)] = []
        for item in items {
            guard let trackId = item["trackId"] as? String, !trackId.isEmpty else { continue }
            let variant = DownloadVariant(rawValue: (item["variant"] as? String) ?? "") ?? .original
            requests.append((trackId: trackId, variant: variant))
        }
        if requests.isEmpty {
            let ids = (call.getArray("trackIds", String.self) ?? [])
                .filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
            requests = ids.map { (trackId: $0, variant: DownloadVariant.original) }
        }
        guard !requests.isEmpty else {
            call.reject("trackIds required")
            return
        }
        let wifiOnly = call.getBool("wifiOnly") ?? DownloadNetworkPolicy.shared.wifiOnly
        let quota = int64Param(call, "quotaBytes") ?? DownloadNetworkPolicy.shared.quotaBytes
        DownloadNetworkPolicy.shared.setPolicy(wifiOnly: wifiOnly, quotaBytes: quota)
        if quota > 0 {
            // Same admission rule as Android: pinned bytes plus this request must fit the quota.
            let requested = requests.reduce(Int64(0)) { sum, request in
                sum + max(0, self.db.getMediaItemById(request.trackId)?.sizeBytes ?? 0)
            }
            let pinned = self.downloads.stats().totalBytes
            if requested > 0 && pinned + requested > quota {
                call.reject(
                    "These downloads would use \(ByteCountFormatter.string(fromByteCount: pinned + requested, countStyle: .file)), over the \(ByteCountFormatter.string(fromByteCount: quota, countStyle: .file)) offline limit. Remove something or raise the limit in Settings.",
                    "DOWNLOAD_POLICY"
                )
                return
            }
        }
        let added = DownloadCenter.shared.enqueue(requests)
        var res = queueSnapshotDict(DownloadCenter.shared.snapshot())
        res["added"] = added
        call.resolve(res)
    }

    /// Applies the Wi-Fi/quota policy to a queue that is already waiting.
    @objc func setDownloadPolicy(_ call: CAPPluginCall) {
        let wifiOnly = call.getBool("wifiOnly") ?? true
        let quota = int64Param(call, "quotaBytes") ?? 0
        DownloadNetworkPolicy.shared.setPolicy(wifiOnly: wifiOnly, quotaBytes: quota)
        call.resolve()
    }

    @objc func networkOnline(_ call: CAPPluginCall) {
        call.resolve(["online": DownloadNetworkPolicy.shared.isOnline])
    }

    @objc func cancelDownloads(_ call: CAPPluginCall) {
        DownloadCenter.shared.cancelAll()
        call.resolve(queueSnapshotDict(DownloadCenter.shared.snapshot()))
    }

    @objc func retryFailedDownloads(_ call: CAPPluginCall) {
        let retried = DownloadCenter.shared.retryFailed()
        var res = queueSnapshotDict(DownloadCenter.shared.snapshot())
        res["added"] = retried
        call.resolve(res)
    }

    @objc func dismissDownloads(_ call: CAPPluginCall) {
        DownloadCenter.shared.dismiss()
        call.resolve(queueSnapshotDict(DownloadCenter.shared.snapshot()))
    }

    @objc func getDownloadQueue(_ call: CAPPluginCall) {
        call.resolve(queueSnapshotDict(DownloadCenter.shared.snapshot()))
    }

    @objc func removeDownload(_ call: CAPPluginCall) {
        guard let trackId = call.getString("trackId"), !trackId.isEmpty else {
            call.reject("trackId required")
            return
        }
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            DownloadCenter.shared.cancel(trackId: trackId)
            let removed = self.downloads.remove(trackId)
            call.resolve(["removed": removed])
        }
    }

    @objc func listDownloads(_ call: CAPPluginCall) {
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            let list = self.downloads.list().map { self.downloadDict($0) }
            call.resolve(["downloads": list])
        }
    }

    @objc func downloadStats(_ call: CAPPluginCall) {
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            let st = self.downloads.stats()
            call.resolve(["count": st.count, "totalBytes": st.totalBytes])
        }
    }

    @objc func cacheStats(_ call: CAPPluginCall) {
        let budget = int64Param(call, "budgetBytes") ?? Self.DEFAULT_CACHE_BUDGET
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            let st = self.cache.stats(requestedBudget: budget)
            call.resolve([
                "bytes": st.bytes,
                "budgetBytes": st.budgetBytes,
                "entries": st.entries,
                "pressure": st.pressure
            ])
        }
    }

    @objc func cacheClear(_ call: CAPPluginCall) {
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            call.resolve(["removed": self.cache.clear()])
        }
    }

    @objc func cacheReconcile(_ call: CAPPluginCall) {
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            let rec = self.cache.reconcile()
            call.resolve([
                "removedEntries": rec.removedEntries,
                "removedOrphans": rec.removedOrphans
            ])
        }
    }

    @objc func prefetchTracks(_ call: CAPPluginCall) {
        let ids = call.getArray("trackIds", String.self) ?? []
        guard !ids.isEmpty else {
            call.resolve()
            return
        }
        let budget = int64Param(call, "budgetBytes") ?? Self.DEFAULT_CACHE_BUDGET
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            for id in ids.prefix(3) {
                if self.cache.budget(requestedBudget: budget) <= 0 { break }
                self.cache.prefetch(trackId: id, requestedBudget: budget)
            }
        }
        call.resolve()
    }

    // MARK: - Local File & Folder Import

    @objc func pickFiles(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self, let vc = self.bridge?.viewController else {
                call.resolve(self?.emptyImportDict(cancelled: true) ?? [:])
                return
            }
            self.pendingPickerCall = call
            self.pendingPickerIsFolder = false
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.audio])
            picker.allowsMultipleSelection = true
            picker.delegate = self
            vc.present(picker, animated: true)
        }
    }

    @objc func pickFolder(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self, let vc = self.bridge?.viewController else {
                call.resolve(self?.emptyImportDict(cancelled: true) ?? [:])
                return
            }
            self.pendingPickerCall = call
            self.pendingPickerIsFolder = true
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.folder])
            picker.allowsMultipleSelection = false
            picker.delegate = self
            vc.present(picker, animated: true)
        }
    }

    public func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        guard let call = pendingPickerCall else { return }
        pendingPickerCall = nil
        call.resolve(emptyImportDict(cancelled: true))
    }

    public func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let call = pendingPickerCall else { return }
        let isFolder = pendingPickerIsFolder
        pendingPickerCall = nil
        if urls.isEmpty {
            call.resolve(emptyImportDict(cancelled: true))
            return
        }
        runImport(call: call) { progress in
            if isFolder, let folderURL = urls.first {
                return self.importer.importFolder(folderURL, onProgress: progress)
            }
            return self.importer.importURLs(urls, onProgress: progress)
        }
    }

    @objc func importPaths(_ call: CAPPluginCall) {
        let paths = call.getArray("paths", String.self) ?? []
        if paths.isEmpty {
            call.resolve(emptyImportDict(cancelled: true))
            return
        }
        runImport(call: call) { progress in
            self.importer.importPaths(paths, onProgress: progress)
        }
    }

    @objc func cancelImport(_ call: CAPPluginCall) {
        importCancelled = true
        call.resolve()
    }

    private func runImport(call: CAPPluginCall, work: @escaping ((Int, Int) -> Void) -> LibraryImporter.Summary) {
        importCancelled = false
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            let summary = work { scanned, imported in
                self.emit("importProgress", [
                    "phase": "importing",
                    "scanned": scanned,
                    "imported": imported
                ])
            }
            let tracks = summary.imported.map { self.trackDict($0) }
            let rejected = summary.rejected.map { item in
                [
                    "path": item.path,
                    "code": item.code,
                    "message": item.code
                ]
            }
            call.resolve([
                "sourceId": LibraryImporter.SOURCE_ID,
                "sourceLabel": LibraryImporter.SOURCE_LABEL,
                "imported": summary.imported.count,
                "duplicates": summary.duplicates,
                "missing": summary.missing,
                "rejected": rejected,
                "tracks": tracks,
                "cancelled": summary.cancelled || self.importCancelled
            ])
        }
    }

    // MARK: - Jellyfin & Sessions

    @objc func saveSession(_ call: CAPPluginCall) {
        let url = call.getString("url") ?? ""
        let userId = call.getString("userId") ?? ""
        let token = call.getString("token") ?? ""
        let rawServerId = call.getString("serverId") ?? ""
        let serverId = rawServerId.isEmpty ? url : rawServerId
        guard !url.isEmpty, !token.isEmpty else {
            call.reject("url and token required")
            return
        }
        let previousToken = JellyfinSessions.get(serverId)?.token
        JellyfinSessions.save(JellyfinSession(serverId: serverId, url: url, userId: userId, token: token))
        if let previousToken = previousToken, previousToken != token {
            // Resume blobs still carry the replaced Authorization header.
            for id in db.idsByServer(serverId) {
                DownloadStore.clearResumeData(trackId: id)
            }
        }
        call.resolve()
    }

    /// Lists stored sessions without their tokens: {sessions: [{serverId, url, userId, hasToken}]}.
    @objc func listSessions(_ call: CAPPluginCall) {
        let sessions: [[String: Any]] = JellyfinSessions.all().map { session in
            [
                "serverId": session.serverId,
                "url": session.url,
                "userId": session.userId,
                "hasToken": !session.token.isEmpty,
            ]
        }
        call.resolve(["sessions": sessions])
    }

    /// One server's session including its token, for the account sync's token vault. Rejects when there is none.
    @objc func getSession(_ call: CAPPluginCall) {
        let serverId = call.getString("serverId") ?? ""
        guard !serverId.isEmpty, let session = JellyfinSessions.get(serverId), !session.token.isEmpty else {
            call.reject("No session")
            return
        }
        call.resolve([
            "serverId": session.serverId,
            "url": session.url,
            "userId": session.userId,
            "token": session.token,
        ])
    }

    @objc func removeSession(_ call: CAPPluginCall) {
        if let serverId = call.getString("serverId"), !serverId.isEmpty {
            JellyfinSessions.remove(serverId)
            // Resume blobs for this server carry the removed token.
            for id in db.idsByServer(serverId) {
                DownloadStore.clearResumeData(trackId: id)
            }
        }
        call.resolve()
    }

    @objc func clearSession(_ call: CAPPluginCall) {
        JellyfinSessions.clear()
        // Resume blobs still carry the old Authorization header.
        DownloadStore.clearAllResumeData()
        call.resolve()
    }

    @objc func removeServerData(_ call: CAPPluginCall) {
        guard let serverId = call.getString("serverId"), !serverId.isEmpty else {
            call.reject("serverId required")
            return
        }
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            JellyfinSessions.remove(serverId)
            var ids = self.db.idsByServer(serverId)
            if !JellyfinSessions.any() {
                ids.append(contentsOf: self.db.unattributedRemoteIds())
            }
            for id in ids {
                DownloadCenter.shared.cancel(trackId: id)
                _ = self.downloads.remove(id)
            }
            self.db.deleteMediaItemsByIds(ids)
            call.resolve(["removed": ids.count])
        }
    }

    @objc func discoverServer(_ call: CAPPluginCall) {
        guard let url = call.getString("url"), !url.isEmpty else {
            call.reject("url required")
            return
        }
        ioQueue.async {
            do {
                let info = try JellyfinClient.discover(baseUrl: url)
                call.resolve([
                    "id": info.id,
                    "name": info.name,
                    "version": info.version,
                    "url": info.baseUrl
                ])
            } catch let error as URLError {
                // A typo or offline device must fail here, not be saved as a
                // URL-only server that only breaks later during sign-in.
                call.reject(
                    "Could not reach that server. Check the address for typos and your connection.",
                    "UNREACHABLE",
                    error
                )
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc func login(_ call: CAPPluginCall) {
        let url = call.getString("url") ?? ""
        let username = call.getString("username") ?? ""
        let password = call.getString("password") ?? ""
        guard !url.isEmpty, !username.isEmpty else {
            call.reject("url and username required")
            return
        }
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            do {
                let auth = try JellyfinClient.authenticate(baseUrl: url, username: username, password: password)
                call.resolve(self.authDict(auth))
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc func syncCatalog(_ call: CAPPluginCall) {
        let url = call.getString("url") ?? ""
        let rawServerId = call.getString("serverId") ?? ""
        let serverId = rawServerId.isEmpty ? url : rawServerId
        // The renderer no longer holds the token; fall back to the stored session.
        let stored = JellyfinSessions.get(serverId)
        let userId = (call.getString("userId") ?? "").isEmpty ? (stored?.userId ?? "") : (call.getString("userId") ?? "")
        let token = (call.getString("token") ?? "").isEmpty ? (stored?.token ?? "") : (call.getString("token") ?? "")
        let rawServerName = (call.getString("serverName") ?? "").trimmingCharacters(in: .whitespaces)
        let serverName = rawServerName.isEmpty ? "Jellyfin" : rawServerName
        guard !url.isEmpty, !userId.isEmpty, !token.isEmpty else {
            call.reject("url, userId, and token required")
            return
        }

        ioQueue.async { [weak self] in
            guard let self = self else { return }
            do {
                var imported = 0
                var startIndex = 0
                let pageSize = 200
                var total = 0
                var seen: Set<String> = []
                repeat {
                    let (items, totalCount) = try JellyfinClient.listAudioItems(
                        baseUrl: url,
                        userId: userId,
                        token: token,
                        startIndex: startIndex,
                        limit: pageSize
                    )
                    total = totalCount
                    if items.isEmpty { break }
                    for item in items {
                        let entity = self.scopedToServer(self.jellyfinEntity(item: item, serverId: serverId, serverName: serverName))
                        self.db.upsertMediaItem(entity)
                        seen.insert(entity.id)
                        imported += 1
                    }
                    startIndex += items.count
                } while startIndex < total

                var removed = 0
                if !seen.isEmpty && startIndex >= total {
                    let gone = self.db.idsByServer(serverId).filter { !seen.contains($0) }
                    for id in gone {
                        DownloadCenter.shared.cancel(trackId: id)
                        _ = self.downloads.remove(id)
                        if let cached = self.cache.lookup(id) {
                            try? FileManager.default.removeItem(at: cached)
                            self.db.deleteCacheEntry(id)
                        }
                    }
                    self.db.deleteMediaItemsByIds(gone)
                    removed = gone.count
                }
                call.resolve([
                    "imported": imported,
                    "total": total,
                    "removed": removed
                ])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc func validateSession(_ call: CAPPluginCall) {
        let serverId = call.getString("serverId") ?? ""
        let stored = JellyfinSessions.get(serverId)
        let url = (call.getString("url") ?? "").isEmpty ? (stored?.url ?? "") : (call.getString("url") ?? "")
        let token = (call.getString("token") ?? "").isEmpty ? (stored?.token ?? "") : (call.getString("token") ?? "")
        guard !url.isEmpty, !token.isEmpty else {
            call.reject("url and token required")
            return
        }
        let explicitItemId = call.getString("itemId")

        ioQueue.async { [weak self] in
            guard let self = self else { return }
            let itemId: String?
            if let explicit = explicitItemId, !explicit.isEmpty {
                itemId = explicit
            } else {
                let remote = self.db.getAllMediaItems().filter { $0.sourceKind == "jellyfin" }
                let match = remote.first(where: { !serverId.isEmpty && $0.serverId == serverId })
                    ?? remote.first(where: { $0.serverId.isEmpty })
                if let m = match {
                    itemId = m.path.isEmpty ? String(m.id.dropFirst(m.id.hasPrefix("jf-") ? 3 : 0)) : m.path
                } else {
                    itemId = nil
                }
            }
            guard let validItemId = itemId else {
                call.resolve(["valid": NSNull()])
                return
            }
            let valid = JellyfinClient.probeStream(baseUrl: url, itemId: validItemId, token: token)
            call.resolve([
                "valid": valid,
                "itemId": validItemId
            ])
        }
    }

    @objc func initiateQuickConnect(_ call: CAPPluginCall) {
        guard let url = call.getString("url"), !url.isEmpty else {
            call.reject("url required")
            return
        }
        ioQueue.async {
            do {
                let initRes = try JellyfinClient.initiateQuickConnect(baseUrl: url)
                call.resolve([
                    "secret": initRes.secret,
                    "code": initRes.code
                ])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc func pollQuickConnect(_ call: CAPPluginCall) {
        let url = call.getString("url") ?? ""
        let secret = call.getString("secret") ?? ""
        guard !url.isEmpty, !secret.isEmpty else {
            call.reject("url and secret required")
            return
        }
        ioQueue.async {
            do {
                let authenticated = try JellyfinClient.quickConnectStatus(baseUrl: url, secret: secret)
                call.resolve(["authenticated": authenticated])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc func loginWithQuickConnect(_ call: CAPPluginCall) {
        let url = call.getString("url") ?? ""
        let secret = call.getString("secret") ?? ""
        guard !url.isEmpty, !secret.isEmpty else {
            call.reject("url and secret required")
            return
        }
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            do {
                let auth = try JellyfinClient.authenticateWithQuickConnect(baseUrl: url, secret: secret)
                call.resolve(self.authDict(auth))
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    // MARK: - User State & Browse Access

    @objc func getBrowseAccess(_ call: CAPPluginCall) {
        call.resolve([
            "allowed": [String](),
            "denied": [String]()
        ])
    }

    @objc func setBrowseAllowed(_ call: CAPPluginCall) {
        call.resolve([
            "allowed": [String](),
            "denied": [String]()
        ])
    }

    @objc func getUserState(_ call: CAPPluginCall) {
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            let seeded = UserDefaults.standard.bool(forKey: Self.USER_STATE_SEEDED_KEY)
            let favorites = self.db.getFavorites().map { $0.trackId }
            call.resolve([
                "seeded": seeded,
                "favorites": favorites
            ])
        }
    }

    @objc func syncUserState(_ call: CAPPluginCall) {
        let favorites = call.getArray("favorites", String.self) ?? []
        let rawPlaylists = call.getArray("playlists", JSObject.self) ?? []
        let carRecommendations = call.getObject("carRecommendations")
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            let favRows = favorites.enumerated().map { FavoriteEntity(trackId: $0.element, position: $0.offset) }
            var plRows: [PlaylistEntity] = []
            var ptRows: [PlaylistTrackEntity] = []

            for (i, obj) in rawPlaylists.enumerated() {
                guard let id = obj["id"] as? String, !id.isEmpty else { continue }
                let name = (obj["name"] as? String) ?? "Playlist"
                let createdAt = (obj["createdAt"] as? NSNumber)?.int64Value ?? 0
                plRows.append(PlaylistEntity(id: id, name: name, createdAt: createdAt, position: i))
                if let trackIds = obj["trackIds"] as? [String] {
                    for (j, tid) in trackIds.enumerated() {
                        ptRows.append(PlaylistTrackEntity(playlistId: id, position: j, trackId: tid))
                    }
                }
            }
            self.db.replaceUserState(favorites: favRows, playlists: plRows, playlistTracks: ptRows)
            if let car = carRecommendations,
               JSONSerialization.isValidJSONObject(car),
               let data = try? JSONSerialization.data(withJSONObject: car),
               let json = String(data: data, encoding: .utf8) {
                self.db.setAppState("car.recommendations", json)
            } else {
                self.db.removeAppState("car.recommendations")
            }
            UserDefaults.standard.set(true, forKey: Self.USER_STATE_SEEDED_KEY)
            call.resolve([
                "favorites": favRows.count,
                "playlists": plRows.count
            ])
        }
    }

    // MARK: - Diagnostics & External Artwork

    @objc func appInfo(_ call: CAPPluginCall) {
        let version = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "1.9.0"
        let buildNumber = Int((Bundle.main.infoDictionary?["CFBundleVersion"] as? String) ?? "27") ?? 27
        let systemVersion = UIDevice.current.systemVersion
        let deviceModel = UIDevice.current.model
        call.resolve([
            "name": "Statocyst",
            "version": version,
            "versionCode": buildNumber,
            "platform": "ios",
            "ios": systemVersion,
            "device": "Apple \(deviceModel)",
            "dataPath": StatocystDatabase.appDataDirectory().path
        ])
    }

    @objc func diagnostics(_ call: CAPPluginCall) {
        let budget = int64Param(call, "budgetBytes") ?? Self.DEFAULT_CACHE_BUDGET
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            let snap = Diagnostics.snapshot(db: self.db, cache: self.cache, cacheBudgetBytes: budget)
            call.resolve([
                "databasePath": snap.databasePath,
                "logPath": snap.logPath,
                "databaseBytes": snap.databaseBytes,
                "cacheBytes": snap.cacheBytes,
                "schemaVersion": snap.schemaVersion,
                "integrity": snap.integrity,
                "queueEntries": snap.queueEntries,
                "trackCount": snap.trackCount
            ])
        }
    }

    @objc func healthChecks(_ call: CAPPluginCall) {
        let budget = int64Param(call, "budgetBytes") ?? Self.DEFAULT_CACHE_BUDGET
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            let checks = Diagnostics.health(db: self.db, cache: self.cache, downloads: self.downloads, cacheBudgetBytes: budget)
            let list = checks.map { c in
                [
                    "id": c.id,
                    "label": c.label,
                    "status": c.status,
                    "detail": c.detail
                ]
            }
            call.resolve(["checks": list])
        }
    }

    @objc func exportSupportBundle(_ call: CAPPluginCall) {
        let budget = int64Param(call, "budgetBytes") ?? Self.DEFAULT_CACHE_BUDGET
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            do {
                let fileURL = try SupportBundle(db: self.db, downloads: self.downloads, cache: self.cache)
                    .write(cacheBudgetBytes: budget)
                let bytes = (try? FileManager.default.attributesOfItem(atPath: fileURL.path)[.size] as? Int64) ?? 0
                self.shareFile(fileURL)
                call.resolve([
                    "path": fileURL.path,
                    "bytes": bytes
                ])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc func getExternalArtwork(_ call: CAPPluginCall) {
        call.resolve(["enabled": ExternalArt.enabled()])
    }

    @objc func setExternalArtwork(_ call: CAPPluginCall) {
        let enabled = call.getBool("enabled") ?? false
        ExternalArt.setEnabled(enabled)
        call.resolve(["enabled": enabled])
    }

    // MARK: - Formatting & Helpers

    private func int64Param(_ call: CAPPluginCall, _ key: String) -> Int64? {
        if let val = call.options[key] as? NSNumber {
            return val.int64Value
        }
        if let str = call.getString(key), let v = Int64(str) {
            return v
        }
        return nil
    }

    private func emit(_ event: String, _ payload: [String: Any]) {
        DispatchQueue.main.async { [weak self] in
            self?.notifyListeners(event, data: payload)
        }
    }

    private func notifyCacheChanged() {
        emit("cacheChanged", [:])
    }

    private func shareFile(_ fileURL: URL) {
        DispatchQueue.main.async { [weak self] in
            guard let vc = self?.bridge?.viewController else { return }
            let activity = UIActivityViewController(activityItems: [fileURL], applicationActivities: nil)
            if let popover = activity.popoverPresentationController {
                popover.sourceView = vc.view
                popover.sourceRect = CGRect(x: vc.view.bounds.midX, y: vc.view.bounds.midY, width: 0, height: 0)
                popover.permittedArrowDirections = []
            }
            vc.present(activity, animated: true)
        }
    }

    private func stateDict(_ s: PlaybackStatePayload) -> [String: Any] {
        return [
            "state": s.state,
            "entryId": s.entryId as Any,
            "trackId": s.trackId as Any,
            "positionMs": s.positionMs,
            "durationMs": s.durationMs,
            "shuffle": s.shuffle,
            "repeat": s.repeatMode,
            "rate": playback.currentRate(),
            "error": s.error as Any,
            "mediaForm": s.mediaForm,
            "presentation": s.presentation,
            "videoAvailable": playback.currentHasVideo()
        ]
    }

    private func queueDict(_ q: PlaybackQueuePayload) -> [String: Any] {
        let entries = q.entries.map { ["entryId": $0.entryId, "trackId": $0.trackId] }
        return [
            "entries": entries,
            "currentEntryId": q.currentEntryId as Any
        ]
    }

    private func queueSnapshotDict(_ snap: DownloadQueueSnapshot) -> [String: Any] {
        let entries = snap.entries.map { e -> [String: Any] in
            [
                "trackId": e.trackId,
                "state": e.state.rawValue,
                "variant": e.variant.rawValue,
                "progress": e.compressProgress as Any,
                "receivedBytes": e.receivedBytes,
                "totalBytes": e.totalBytes as Any,
                "attempt": e.attempt,
                "error": e.error as Any
            ]
        }
        return [
            "total": snap.total,
            "done": snap.done,
            "failed": snap.failed,
            "pending": snap.pending,
            "finished": snap.finished,
            "receivedBytes": snap.receivedBytes,
            "totalBytes": snap.totalBytes as Any,
            "sizesKnown": snap.sizesKnown,
            "entries": entries
        ]
    }

    private func trackDict(
        _ t: MediaItemEntity,
        lastPlayedAt: String? = nil,
        playCount: Int = 0
    ) -> [String: Any] {
        return [
            "id": t.id,
            "title": t.title,
            "artist": t.artist,
            "album": t.album,
            "albumArtist": t.albumArtist as Any,
            "durationMs": t.durationMs,
            "sourceKind": t.sourceKind,
            "sourceLabel": t.sourceLabel,
            "sourceId": t.sourceId,
            "trackNo": t.trackNo as Any,
            "year": t.year as Any,
            "genre": t.genre as Any,
            "format": t.format as Any,
            "sizeBytes": t.sizeBytes,
            "bitrate": t.bitrate as Any,
            "jellyfinImageTag": t.jellyfinImageTag as Any,
            "albumId": t.albumId as Any,
            "mediaKind": t.mediaKind,
            "mediaForm": StatocystDatabase.normalizedMediaForm(t.mediaForm),
            "artworkUrl": artworkFor(t) as Any,
            "artistArtworkUrl": NSNull(),
            "missing": t.missing,
            "lastPlayedAt": lastPlayedAt as Any,
            "playCount": playCount
        ]
    }

    private func artworkFor(_ t: MediaItemEntity) -> String? {
        if t.sourceKind == "podcast" {
            guard let path = t.artworkPath, !path.isEmpty else { return nil }
            return LocalMediaServer.localUri(for: URL(fileURLWithPath: path))
        }
        guard t.sourceKind.hasPrefix("jellyfin") else { return nil }
        let itemId = (t.albumId?.isEmpty == false) ? t.albumId! : String(t.id.dropFirst(t.id.hasPrefix("jf-") ? 3 : 0))
        let tag = (t.albumId?.isEmpty == false) ? (t.jellyfinImageTag ?? "") : ""
        return LocalMediaServer.artUri(itemId: itemId, tag: tag)
    }

    private func downloadDict(_ d: DownloadEntity) -> [String: Any] {
        let track = db.getMediaItemById(d.trackId)
        return [
            "trackId": d.trackId,
            "localPath": d.localPath,
            "sizeBytes": d.sizeBytes,
            "sha256": d.sha256,
            "container": d.container as Any,
            "verified": d.verified,
            "createdAt": d.createdAt,
            "mediaForm": StatocystDatabase.normalizedMediaForm(track?.mediaForm)
        ]
    }

    private func downloadSummaryDict(_ d: DownloadEntity, variant: DownloadVariant = .original) -> [String: Any] {
        let track = db.getMediaItemById(d.trackId)
        return [
            "trackId": d.trackId,
            "sizeBytes": d.sizeBytes,
            "sha256": d.sha256,
            "verified": d.verified,
            "variant": variant.rawValue,
            "container": d.container as Any,
            "mediaForm": StatocystDatabase.normalizedMediaForm(track?.mediaForm)
        ]
    }

    private func authDict(_ auth: JellyfinAuthResult) -> [String: Any] {
        return [
            "serverId": auth.serverId,
            "userId": auth.userId,
            "userName": auth.userName,
            "accessToken": auth.accessToken
        ]
    }

    private func emptyImportDict(cancelled: Bool) -> [String: Any] {
        return [
            "sourceId": NSNull(),
            "sourceLabel": NSNull(),
            "imported": 0,
            "duplicates": 0,
            "missing": 0,
            "rejected": [[String: Any]](),
            "tracks": [[String: Any]](),
            "cancelled": cancelled
        ]
    }

    private func scopedToServer(_ entity: MediaItemEntity) -> MediaItemEntity {
        let itemId = entity.path
        var hash: UInt32 = 0
        for byte in entity.serverId.utf8 {
            hash = hash &* 31 &+ UInt32(byte)
        }
        let tag = String(hash, radix: 16)
        var scoped = entity
        scoped.id = "jf-\(tag)-\(itemId)"
        scoped.pathKey = "jellyfin:\(tag):\(itemId)"
        let plain = db.getMediaItemById(entity.id)
        let ownedByOther = plain != nil && !plain!.serverId.isEmpty && plain!.serverId != entity.serverId
        if ownedByOther || db.getMediaItemById(scoped.id) != nil {
            return scoped
        }
        return entity
    }

    private func jellyfinEntity(item: [String: Any], serverId: String, serverName: String) -> MediaItemEntity {
        let sources = item["MediaSources"] as? [[String: Any]]
        let source = sources?.first
        let now = ISO8601DateFormatter().string(from: Date())
        let id = (item["Id"] as? String) ?? ""
        let name = (item["Name"] as? String) ?? "Untitled"
        let artists = item["Artists"] as? [String]
        let albumArtist = (item["AlbumArtist"] as? String) ?? "Unknown artist"
        let artist = artists?.first ?? albumArtist
        let album = (item["Album"] as? String) ?? "Unknown album"
        let container = (source?["Container"] as? String) ?? "audio"
        let codec = source?["Codec"] as? String
        let bitrate = (source?["Bitrate"] as? Int).flatMap { $0 > 0 ? $0 : nil }
        let sizeBytes = (source?["Size"] as? NSNumber)?.int64Value ?? 0
        let ticks = (item["RunTimeTicks"] as? NSNumber)?.int64Value ?? 0
        let durationMs = ticks / 10_000
        let genres = (item["Genres"] as? [String])?.joined(separator: ", ")
        let imageTags = item["ImageTags"] as? [String: Any]
        let primaryTag = (item["AlbumPrimaryImageTag"] as? String).flatMap { $0.isEmpty ? nil : $0 }
            ?? (imageTags?["Primary"] as? String).flatMap { $0.isEmpty ? nil : $0 }
        let albumId = (item["AlbumId"] as? String).flatMap { $0.isEmpty ? nil : $0 }

        return MediaItemEntity(
            id: "jf-\(id)",
            sourceId: "jellyfin",
            path: id,
            pathKey: "jellyfin:\(id)",
            fileName: name,
            ext: container,
            sizeBytes: sizeBytes,
            mtimeMs: 0,
            title: name,
            artist: artist,
            album: album,
            albumArtist: albumArtist,
            trackNo: item["IndexNumber"] as? Int,
            discNo: item["ParentIndexNumber"] as? Int,
            year: item["ProductionYear"] as? Int,
            genre: genres,
            durationMs: durationMs,
            bitrate: bitrate,
            sampleRate: nil,
            channels: nil,
            codec: codec,
            format: container,
            artworkPath: nil,
            jellyfinImageTag: primaryTag,
            sourceKind: "jellyfin",
            sourceLabel: serverName,
            addedAt: now,
            updatedAt: now,
            missing: false,
            albumId: albumId,
            serverId: serverId
        )
    }
}
