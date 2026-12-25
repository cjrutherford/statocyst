import CarPlay
import Network
import UIKit

/**
 * CarPlay audio scene.
 *
 * Browse data comes from the same SQLite database as the phone UI. Playback is
 * delegated to PlaybackManager, whose MPRemoteCommandCenter registrations remain
 * the single transport authority used by Lock Screen, Control Center and
 * CarPlay's Now Playing template. The WebView is never involved.
 */
final class CarPlaySceneDelegate: UIResponder, CPTemplateApplicationSceneDelegate, CPInterfaceControllerDelegate {
    private let db = StatocystDatabase.shared
    private let downloads = DownloadManager()
    private let podcasts = PodcastRepository.shared

    private var interfaceController: CPInterfaceController?
    private var pathMonitor: NWPathMonitor?
    private var isOffline = false
    private var tracksById: [String: CarPlayTrack] = [:]
    private var lastTracksEmpty = false

    // MARK: - Scene lifecycle

    func templateApplicationScene(
        _ templateApplicationScene: CPTemplateApplicationScene,
        didConnect interfaceController: CPInterfaceController
    ) {
        connect(interfaceController)
    }

    func templateApplicationScene(
        _ templateApplicationScene: CPTemplateApplicationScene,
        didConnect interfaceController: CPInterfaceController,
        to window: CPWindow
    ) {
        connect(interfaceController)
    }

    func templateApplicationScene(
        _ templateApplicationScene: CPTemplateApplicationScene,
        didDisconnectInterfaceController interfaceController: CPInterfaceController
    ) {
        disconnect(interfaceController)
    }

    func templateApplicationScene(
        _ templateApplicationScene: CPTemplateApplicationScene,
        didDisconnect interfaceController: CPInterfaceController,
        from window: CPWindow
    ) {
        disconnect(interfaceController)
    }

    private func connect(_ controller: CPInterfaceController) {
        guard interfaceController !== controller else { return }
        interfaceController = controller
        controller.delegate = self
        startNetworkMonitor()
        configureNowPlaying()
        reloadBrowse()
        applyArtworkForCurrentTrack()
    }

    private func disconnect(_ controller: CPInterfaceController) {
        guard interfaceController === controller else { return }
        interfaceController = nil
        tracksById = [:]
        lastTracksEmpty = false
        stopNetworkMonitor()
    }

    // MARK: - Interface controller delegate

    func templateWillAppear(_ aTemplate: CPTemplate, animated: Bool) {
        guard aTemplate === CPNowPlayingTemplate.shared else { return }
        applyArtworkForCurrentTrack()
    }

    // MARK: - Root templates

    private func reloadBrowse() {
        guard let controller = interfaceController else { return }
        let snapshot = browseSnapshot()
        tracksById = snapshot.tracksById
        lastTracksEmpty = snapshot.library.isEmpty
        controller.setRootTemplate(makeRootTemplate(snapshot: snapshot), animated: false, completion: nil)
    }

    private struct BrowseCategory {
        let title: String
        let sections: [CarPlaySection]
        let queue: [String]
        let imageName: String
        var mixes: [CarPlayMix] = []
    }

    private func makeRootTemplate(snapshot: BrowseSnapshot) -> CPTabBarTemplate {
        let categories: [BrowseCategory] = [
            BrowseCategory(
                title: "For you",
                sections: [],
                queue: [],
                imageName: "sparkles",
                mixes: snapshot.mixes
            ),
            BrowseCategory(
                title: "Library",
                sections: CarPlayBrowse.library(tracks: snapshot.library, isOffline: isOffline, needsSignIn: snapshot.needsSignIn),
                queue: snapshot.library.map { $0.id },
                imageName: "music.note.list"
            ),
            BrowseCategory(
                title: "Albums",
                sections: CarPlayBrowse.albums(tracks: snapshot.library),
                queue: [],
                imageName: "square.stack"
            ),
            BrowseCategory(
                title: "Artists",
                sections: CarPlayBrowse.artists(tracks: snapshot.library),
                queue: [],
                imageName: "person.2"
            ),
            BrowseCategory(
                title: "Playlists",
                sections: CarPlayBrowse.playlists(snapshot.playlists),
                queue: [],
                imageName: "list.bullet"
            ),
            BrowseCategory(
                title: "Podcasts",
                sections: CarPlayBrowse.podcasts(snapshot.podcasts),
                queue: [],
                imageName: "mic"
            ),
            BrowseCategory(
                title: "Downloaded",
                sections: CarPlayBrowse.downloaded(tracks: snapshot.downloaded),
                queue: snapshot.downloaded.map { $0.id },
                imageName: "arrow.down.circle"
            )
        ]

        let maximumTabs = max(1, CPTabBarTemplate.maximumTabCount)

        if categories.count <= maximumTabs {
            let templates: [CPTemplate] = categories.map { makeTemplate($0) }
            return CPTabBarTemplate(templates: templates)
        }

        // Audio-entitled hosts currently allow four tabs. Keep every required
        // destination reachable by folding the overflow into a final More tab.
        let directCount = max(0, maximumTabs - 1)
        let direct = categories.prefix(directCount).map { makeTemplate($0) }
        let overflow = Array(categories.dropFirst(directCount))
        var templates: [CPTemplate] = direct
        templates.append(makeMoreTemplate(overflow))
        return CPTabBarTemplate(templates: templates)
    }

    private func makeTemplate(_ category: BrowseCategory) -> CPTemplate {
        if category.title == "For you" {
            return makeForYouTemplate(mixes: category.mixes)
        }
        return makeListTemplate(
            title: category.title,
            sections: category.sections,
            queue: category.queue,
            tabImageName: category.imageName
        )
    }

    private func makeForYouTemplate(mixes: [CarPlayMix]) -> CPTemplate {
        let usable = mixes.filter { !$0.trackIds.isEmpty }
        guard !usable.isEmpty else {
            let item = CPListItem(
                text: "For you is warming up",
                detailText: "Open Statocyst on your phone to build a mix from your recent listening."
            )
            item.isEnabled = false
            let template = CPListTemplate(title: "For you", sections: [CPListSection(items: [item])])
            template.tabTitle = "For you"
            template.tabImage = UIImage(systemName: "sparkles")
            return template
        }

        let buttons: [CPGridButton] = usable.prefix(8).enumerated().map { index, mix in
            CPGridButton(
                titleVariants: [mix.title],
                image: CarPlayArtwork.mixTile(index: index)
            ) { [weak self] _ in
                self?.pushTrackList(
                    title: mix.title,
                    trackIds: mix.trackIds,
                    reasons: mix.reasons
                )
            }
        }
        let template = CPGridTemplate(title: "For you", gridButtons: buttons)
        template.tabTitle = "For you"
        template.tabImage = UIImage(systemName: "sparkles")
        return template
    }

    private func makeMoreTemplate(_ categories: [BrowseCategory]) -> CPListTemplate {
        let items: [CPListTemplateItem] = categories.map { category -> CPListTemplateItem in
            let item = CPListItem(text: category.title, detailText: nil)
            item.handler = { [weak self] _, completion in
                self?.pushCategory(category)
                completion()
            }
            return item
        }
        let more = CPListTemplate(title: "More", sections: [CPListSection(items: items)])
        more.tabTitle = "More"
        more.tabImage = UIImage(systemName: "ellipsis")
        return more
    }

    private func pushCategory(_ category: BrowseCategory) {
        interfaceController?.pushTemplate(makeTemplate(category), animated: true, completion: nil)
    }

    private func makeListTemplate(
        title: String,
        sections: [CarPlaySection],
        queue: [String],
        tabImageName: String? = nil
    ) -> CPListTemplate {
        // CarPlay rejects templates over its item/section limits, so truncate and say so.
        let maxItems = max(2, CPListTemplate.maximumItemCount)
        let maxSections = max(1, CPListTemplate.maximumSectionCount)
        let totalRows = sections.reduce(0) { $0 + $1.rows.count }
        let needsTruncation = totalRows > maxItems || sections.count > maxSections
        var budget = needsTruncation ? maxItems - 1 : maxItems // reserve one row for the note
        var shown = 0
        var cpSections: [CPListSection] = []
        for section in sections.prefix(maxSections) {
            if budget <= 0 { break }
            let rows = section.rows.prefix(budget)
            budget -= rows.count
            shown += rows.count
            let items: [CPListTemplateItem] = rows.map { makeItem($0, queue: queue) }
            cpSections.append(CPListSection(items: items, header: section.header, sectionIndexTitle: nil))
        }
        if needsTruncation {
            let note = CPListItem(
                text: "More\u{2026}",
                detailText: "Showing \(shown) of \(totalRows). Use search or your phone to see the rest."
            )
            note.isEnabled = false
            if let last = cpSections.popLast() {
                cpSections.append(CPListSection(
                    items: last.items + [note as CPListTemplateItem],
                    header: last.header,
                    sectionIndexTitle: nil
                ))
            } else {
                cpSections.append(CPListSection(items: [note]))
            }
        }
        let template = CPListTemplate(title: title, sections: cpSections)
        template.tabTitle = title
        if let tabImageName = tabImageName {
            template.tabImage = UIImage(systemName: tabImageName)
        }
        return template
    }

    private func makeItem(_ row: CarPlayRow, queue: [String]) -> CPListItem {
        let item = CPListItem(text: row.title, detailText: row.subtitle)
        switch row.destination {
        case .empty:
            item.isEnabled = false
        case .track(let trackId):
            item.handler = { [weak self] _, completion in
                self?.startPlayback(trackId: trackId, queue: queue)
                completion()
            }
        case .group(let title, let trackIds):
            item.handler = { [weak self] _, completion in
                self?.pushTrackList(title: title, trackIds: trackIds)
                completion()
            }
        }
        if let trackId = row.artworkTrackId,
           let entity = db.getMediaItemById(trackId) {
            CarPlayArtwork.loadImage(for: entity) { image in
                if let image = image {
                    item.setImage(image)
                }
            }
        }
        return item
    }

    private func pushTrackList(
        title: String,
        trackIds: [String],
        reasons: [String: String] = [:]
    ) {
        let tracks = trackIds.compactMap { tracksById[$0] }
        let template = makeListTemplate(
            title: title,
            sections: CarPlayBrowse.trackList(tracks: tracks, reasons: reasons),
            queue: tracks.map { $0.id }
        )
        interfaceController?.pushTemplate(template, animated: true, completion: nil)
    }

    // MARK: - Now Playing

    private func configureNowPlaying() {
        let nowPlaying = CPNowPlayingTemplate.shared
        nowPlaying.isUpNextButtonEnabled = false
        nowPlaying.isAlbumArtistButtonEnabled = false

        // Shuffle and repeat buttons are deliberately not installed. CarPlay
        // derives their selected state from MPRemoteCommandCenter's
        // changeShuffleMode/changeRepeatMode commands, which PlaybackManager
        // does not register. Transport remains owned by PlaybackManager.
    }

    private func pushNowPlaying() {
        // Audio-entitled hosts only allow list/grid templates as tab roots, so
        // the shared Now Playing template is pushed onto the active tab.
        guard let controller = interfaceController else { return }
        let nowPlaying = CPNowPlayingTemplate.shared
        guard !controller.templates.contains(where: { $0 === nowPlaying }) else { return }
        controller.pushTemplate(nowPlaying, animated: true, completion: nil)
    }

    private func applyArtworkForCurrentTrack() {
        guard let trackId = PlaybackManager.shared.getPlaybackState().state.trackId else { return }
        CarPlayArtwork.applyNowPlayingArtwork(trackId: trackId)
    }

    // MARK: - Playback

    private func startPlayback(trackId: String, queue: [String]) {
        guard let index = queue.firstIndex(of: trackId) else { return }
        let slots = queue.enumerated().map { offset, id in
            PlaybackQueueSlot(entryId: "carplay-\(offset)-\(id)", trackId: id)
        }
        let entryId = slots[index].entryId

        PlaybackManager.shared.setQueue(
            newEntries: slots,
            currentEntryId: entryId,
            startPositionMs: 0,
            playImmediately: true,
            keepCurrent: false,
            cacheBudgetBytes: nil,
            quality: nil
        )
        let state = PlaybackManager.shared.getPlaybackState().state
        guard state.state != "error" else { return }
        CarPlayArtwork.applyNowPlayingArtwork(trackId: trackId)
        pushNowPlaying()
    }

    // MARK: - Browse snapshot

    private struct BrowseSnapshot {
        let needsSignIn: Bool
        let library: [CarPlayTrack]
        let downloaded: [CarPlayTrack]
        let playlists: [CarPlayPlaylist]
        let podcasts: [CarPlayPodcastFeed]
        let tracksById: [String: CarPlayTrack]
        let mixes: [CarPlayMix]
    }

    private func browseSnapshot() -> BrowseSnapshot {
        let all = db.getAllMediaItems().filter { $0.mediaKind == "music" }
        let hidden = Duplicates.hiddenToKeeper(all)
        let visible = Duplicates.collapse(all)
        let entitiesById = Dictionary(uniqueKeysWithValues: all.map { ($0.id, $0) })

        let validDownloads = downloads.list()
        let downloadedIds = Set(validDownloads.map { $0.trackId })
        let library = visible.map { track(from: $0, downloaded: downloadedIds.contains($0.id)) }

        var downloaded: [CarPlayTrack] = []
        var seenDownloads = Set<String>()
        for record in validDownloads {
            guard seenDownloads.insert(record.trackId).inserted,
                  let entity = entitiesById[record.trackId] else {
                continue
            }
            downloaded.append(track(from: entity, downloaded: true))
        }

        let playlistTrackRows = db.getAllPlaylistTracks()
        var playlistTrackIds: [String: [String]] = [:]
        for row in playlistTrackRows {
            playlistTrackIds[row.playlistId, default: []].append(row.trackId)
        }
        let playlists = db.getAllPlaylists().map { entity in
            CarPlayPlaylist(
                id: entity.id,
                name: entity.name,
                trackIds: playlistTrackIds[entity.id] ?? []
            )
        }

        var tracksById: [String: CarPlayTrack] = [:]
        for item in library {
            tracksById[item.id] = item
        }
        for item in downloaded {
            tracksById[item.id] = item
        }
        for (id, entity) in entitiesById where tracksById[id] == nil {
            tracksById[id] = track(from: entity, downloaded: downloadedIds.contains(id))
        }

        var podcastFeeds: [CarPlayPodcastFeed] = []
        for record in podcasts.listFeeds() {
            let episodes = podcasts.listEpisodes(feedId: record.feed.id)
            let episodeTracks = episodes.map { episode in
                let item = track(
                    from: episode.media,
                    downloaded: downloadedIds.contains(episode.media.id)
                )
                tracksById[item.id] = item
                return item
            }
            podcastFeeds.append(
                CarPlayPodcastFeed(
                    id: record.feed.id,
                    title: record.feed.title,
                    author: record.feed.author,
                    episodeTrackIds: episodeTracks.map { $0.id }
                )
            )
        }

        let favoriteIds = Set(db.getFavorites().map { hidden[$0.trackId] ?? $0.trackId })
        let recentPlays = db.getRecentPlays(limit: 30).map { row in
            CarPlayPlayed(
                trackId: hidden[row.trackId] ?? row.trackId,
                playedAt: row.playedAt,
                playCount: row.playCount
            )
        }

        var mixes: [CarPlayMix] = []
        if let raw = db.getAppState("car.recommendations"),
           let data = raw.data(using: .utf8),
           let snapshot = try? JSONDecoder().decode(CarPlayRecommendationSnapshot.self, from: data),
           snapshot.version == 1,
           !CarPlayRecommender.isStale(snapshot) {
            mixes = snapshot.mixes.compactMap { mix in
                let known = mix.trackIds.filter { tracksById[$0] != nil }
                guard !known.isEmpty else { return nil }
                return CarPlayMix(
                    id: mix.id,
                    title: mix.title,
                    subtitle: mix.subtitle,
                    trackIds: known,
                    reasons: mix.reasons
                )
            }
        }
        if mixes.isEmpty {
            let fallback = CarPlayRecommender.snapshot(
                tracks: visible,
                favorites: favoriteIds,
                recent: recentPlays
            )
            mixes = fallback.mixes.compactMap { mix in
                let known = mix.trackIds.filter { tracksById[$0] != nil }
                guard !known.isEmpty else { return nil }
                return CarPlayMix(
                    id: mix.id,
                    title: mix.title,
                    subtitle: mix.subtitle,
                    trackIds: known,
                    reasons: mix.reasons
                )
            }
        }

        let signedIn = Set(JellyfinSessions.all().map { $0.serverId })
        let needsSignIn = visible.contains { track in
            track.sourceKind.hasPrefix("jellyfin") && !downloadedIds.contains(track.id)
                && (track.serverId.isEmpty ? signedIn.isEmpty : !signedIn.contains(track.serverId))
        }
        return BrowseSnapshot(
            needsSignIn: needsSignIn,
            library: library,
            downloaded: downloaded,
            playlists: playlists,
            podcasts: podcastFeeds,
            tracksById: tracksById,
            mixes: mixes
        )
    }

    private func track(from entity: MediaItemEntity, downloaded: Bool) -> CarPlayTrack {
        return CarPlayTrack(
            id: entity.id,
            title: entity.title,
            artist: entity.artist,
            album: entity.album,
            albumArtist: entity.albumArtist,
            durationMs: entity.durationMs,
            isDownloaded: downloaded,
            isPodcast: entity.mediaKind == "podcast"
        )
    }

    // MARK: - Connectivity

    private func startNetworkMonitor() {
        guard pathMonitor == nil else { return }
        let monitor = NWPathMonitor()
        let queue = DispatchQueue(
            label: "com.hopefulaspirationsindustries.statocyst.carplay-network",
            qos: .utility
        )
        monitor.pathUpdateHandler = { [weak self] path in
            let offline = path.status != .satisfied
            Task { @MainActor [weak self] in
                guard let self = self else { return }
                guard offline != self.isOffline else { return }
                self.isOffline = offline
                if self.lastTracksEmpty {
                    self.reloadBrowse()
                }
            }
        }
        monitor.start(queue: queue)
        pathMonitor = monitor
    }

    private func stopNetworkMonitor() {
        pathMonitor?.cancel()
        pathMonitor = nil
    }
}
