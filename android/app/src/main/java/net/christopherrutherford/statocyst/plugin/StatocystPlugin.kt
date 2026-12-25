package net.christopherrutherford.statocyst.plugin

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.StatFs
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import androidx.core.content.FileProvider
import java.io.File
import kotlinx.coroutines.runBlocking
import net.christopherrutherford.statocyst.diagnostics.Diagnostics
import net.christopherrutherford.statocyst.diagnostics.SupportBundle
import net.christopherrutherford.statocyst.artwork.ExternalArt
import net.christopherrutherford.statocyst.db.DownloadEntity
import net.christopherrutherford.statocyst.db.MediaItemDao
import net.christopherrutherford.statocyst.db.MediaItemEntity
import net.christopherrutherford.statocyst.db.FavoriteEntity
import net.christopherrutherford.statocyst.db.PlaylistEntity
import net.christopherrutherford.statocyst.db.PlaylistTrackEntity
import net.christopherrutherford.statocyst.db.StatocystDatabase
import net.christopherrutherford.statocyst.cache.MediaCache
import net.christopherrutherford.statocyst.downloads.DownloadCenter
import net.christopherrutherford.statocyst.downloads.DownloadManager
import net.christopherrutherford.statocyst.downloads.DownloadPolicy
import net.christopherrutherford.statocyst.downloads.DownloadProfile
import net.christopherrutherford.statocyst.jellyfin.JellyfinSession
import net.christopherrutherford.statocyst.jellyfin.JellyfinSessions
import net.christopherrutherford.statocyst.downloads.QueueSnapshot
import net.christopherrutherford.statocyst.jellyfin.JellyfinArtwork
import net.christopherrutherford.statocyst.jellyfin.JellyfinAlbumArt
import net.christopherrutherford.statocyst.jellyfin.JellyfinClient
import net.christopherrutherford.statocyst.library.Duplicates
import net.christopherrutherford.statocyst.library.LibraryImporter
import net.christopherrutherford.statocyst.media.BrowseAccess
import net.christopherrutherford.statocyst.media.CarRecommendations
import net.christopherrutherford.statocyst.media.LocalMediaServer
import net.christopherrutherford.statocyst.media.AdaptiveQuality
import net.christopherrutherford.statocyst.media.PlaybackService
import net.christopherrutherford.statocyst.media.QueueItems
import net.christopherrutherford.statocyst.media.QueueContinuity
import net.christopherrutherford.statocyst.media.StreamFailover
import net.christopherrutherford.statocyst.media.VideoPresentation
import android.content.ComponentName
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import com.google.common.util.concurrent.ListenableFuture
import org.json.JSONArray
import org.json.JSONObject
import net.christopherrutherford.statocyst.podcast.PodcastCredentialsStore
import net.christopherrutherford.statocyst.podcast.PodcastEpisodeRecord
import net.christopherrutherford.statocyst.podcast.PodcastFeedRecord
import net.christopherrutherford.statocyst.podcast.PodcastRepository
import net.christopherrutherford.statocyst.podcast.PodcastTransport
import java.security.MessageDigest
import java.time.Instant

@CapacitorPlugin(name = "Statocyst")
class StatocystPlugin : Plugin() {
    private val db by lazy { StatocystDatabase.getInstance(context) }
    private val dao: MediaItemDao by lazy { db.mediaItemDao() }
    private val downloads by lazy { DownloadManager(context) }
    private val cache by lazy { MediaCache(context) }
    private val importer by lazy { LibraryImporter(context) }
    private val podcastRepo by lazy { PodcastRepository(db) }
    private val podcastTransport by lazy { PodcastTransport("Statocyst") }
    private val podcastCredentials by lazy { PodcastCredentialsStore(context) }

    @Volatile
    private var importCancelled = false

    // ---------------------------------------------------------------- library

    @PluginMethod
    fun listTracks(call: PluginCall) {
        io(call) {
            val all = dao.getAll().filter { it.mediaKind == "music" }
            val hidden = Duplicates.hiddenToKeeper(all)
            val aliases = hidden.entries.groupBy({ it.value }, { it.key })
            // Recently played is per visible row. A hidden duplicate may be the row
            // that actually played, so fold its timestamp into the keeper.
            val recentByTrack = mutableMapOf<String, Pair<Long, Int>>()
            for (recent in db.userDao().recents(200)) {
                val keeper = hidden[recent.trackId] ?: recent.trackId
                val existing = recentByTrack[keeper]
                if (existing == null || recent.playedAt > existing.first) {
                    recentByTrack[keeper] = recent.playedAt to recent.playCount
                }
            }
            val tracks = all.filterNot { it.id in hidden }.map { track ->
                val recent = recentByTrack[track.id]
                trackJson(
                    track,
                    recent?.first?.let { Instant.ofEpochMilli(it).toString() },
                    recent?.second ?: 0,
                ).also { json ->
                    aliases[track.id]?.let { json.put("aliases", JSArray(it)) }
                }
            }
            call.resolve(JSObject().put("tracks", JSArray(tracks)))
        }
    }

    @PluginMethod
    fun removeTrack(call: PluginCall) {
        val trackId = call.getString("trackId") ?: ""
        if (trackId.isEmpty()) { call.reject("trackId required"); return }
        io(call) {
            cache.lookup(trackId)?.delete()
            downloads.remove(trackId)
            val removed = importer.removeTrack(trackId)
            PlaybackService.onCatalogChanged()
            call.resolve(JSObject().put("removed", removed))
        }
    }

    @PluginMethod
    fun libraryStats(call: PluginCall) {
        io(call) {
            val tracks = Duplicates.collapse(dao.getAll().filter { it.mediaKind == "music" })
            val duration = tracks.sumOf { it.durationMs }
            call.resolve(
                JSObject()
                    .put("tracks", tracks.size)
                    .put("albums", tracks.map { it.album }.distinct().size)
                    .put("artists", tracks.map { it.artist }.distinct().size)
                    .put("durationMs", duration)
                    .put("missing", tracks.count { it.missing }),
            )
        }
    }

    // ---------------------------------------------------------------- podcasts

    @PluginMethod
    fun fetchPodcastText(call: PluginCall) {
        val url = call.getString("url")
        if (url.isNullOrEmpty()) {
            call.reject("url required")
            return
        }
        val allowLocal = call.getBoolean("allowLocalNetwork") ?: false
        val etag = call.getString("etag")
        val lastModified = call.getString("lastModified")
        val allowHtml = call.getBoolean("allowHtml") ?: true
        call.getBoolean("allowLocalNetwork")?.let { rememberPodcastAllowLocal(it) }
        io(call) {
            val result = podcastTransport.fetchText(url, allowLocal, etag, lastModified, allowHtml)
            call.resolve(
                JSObject()
                    .put("status", result.status)
                    .put("finalUrl", result.finalUrl)
                    .put("body", result.body)
                    .put("contentType", result.contentType)
                    .put("etag", result.etag)
                    .put("lastModified", result.lastModified),
            )
        }
    }

    /** Chapters (1 MB) and transcripts (5 MB): public http(s) only, 15 s timeout. */
    @PluginMethod
    fun fetchPodcastSideDocument(call: PluginCall) {
        val url = call.getString("url")
        if (url.isNullOrEmpty()) {
            call.reject("url required")
            return
        }
        val allowLocal = call.getBoolean("allowLocalNetwork") ?: false
        val limit = if (call.getString("kind") == "transcript") {
            PodcastTransport.SIDE_TRANSCRIPT_MAX_BYTES
        } else {
            PodcastTransport.SIDE_CHAPTERS_MAX_BYTES
        }
        io(call) {
            val result = podcastTransport.fetchSideDocument(url, allowLocal, limit)
            call.resolve(
                JSObject()
                    .put("finalUrl", result.finalUrl)
                    .put("body", result.body)
                    .put("contentType", result.contentType),
            )
        }
    }

    @PluginMethod
    fun cachePodcastArtwork(call: PluginCall) {
        val url = call.getString("url")
        if (url.isNullOrEmpty()) {
            call.reject("url required")
            return
        }
        val allowLocal = call.getBoolean("allowLocalNetwork") ?: false
        io(call) {
            val bytes = podcastTransport.fetchImage(url, allowLocal)
            if (bytes == null) {
                call.resolve(JSObject().put("path", null as Any?))
                return@io
            }
            val directory = File(context.filesDir, "podcast-art").apply { mkdirs() }
            val hash = MessageDigest.getInstance("SHA-256").digest(url.toByteArray())
                .joinToString("") { "%02x".format(it) }
            val extension = url.substringBefore('?').substringAfterLast('.', "jpg").lowercase()
                .takeIf { it in setOf("jpg", "jpeg", "png", "webp", "gif") } ?: "jpg"
            val file = File(directory, "podcast-$hash.$extension")
            file.writeBytes(bytes)
            call.resolve(
                JSObject()
                    .put("path", file.absolutePath)
                    .put("url", LocalMediaServer.localUri(context, file)),
            )
        }
    }

    @PluginMethod
    fun listPodcastFeeds(call: PluginCall) {
        io(call) {
            val feeds = podcastRepo.listFeeds().map { feedJson(it) }
            call.resolve(JSObject().put("feeds", JSArray(feeds)))
        }
    }

    @PluginMethod
    fun listPodcastEpisodes(call: PluginCall) {
        val feedId = call.getString("feedId")
        if (feedId.isNullOrEmpty()) {
            call.reject("feedId required")
            return
        }
        io(call) {
            val episodes = podcastRepo.listEpisodes(feedId).map { episodeJson(it) }
            call.resolve(JSObject().put("episodes", JSArray(episodes)))
        }
    }

    @PluginMethod
    fun getPodcastEpisode(call: PluginCall) {
        val id = call.getString("episodeId")
        if (id.isNullOrEmpty()) {
            call.reject("episodeId required")
            return
        }
        io(call) {
            val episode = podcastRepo.getEpisode(id)
            call.resolve(JSObject().put("episode", episode?.let { episodeJson(it) }))
        }
    }

    @PluginMethod
    fun savePodcastFeed(call: PluginCall) {
        val feedPayload = call.getString("feedJson")
        val episodesJson = call.getString("episodesJson") ?: "[]"
        if (feedPayload.isNullOrEmpty()) {
            call.reject("feedJson required")
            return
        }
        io(call) {
            val feed = podcastRepo.saveFeed(JSONObject(feedPayload), JSONArray(episodesJson))
            call.resolve(JSObject().put("feed", feedJson(feed)))
        }
    }

    @PluginMethod
    fun updatePodcastFeed(call: PluginCall) {
        val feedId = call.getString("feedId")
        val patchJson = call.getString("patchJson")
        if (feedId.isNullOrEmpty() || patchJson.isNullOrEmpty()) {
            call.reject("feedId and patchJson required")
            return
        }
        io(call) {
            val feed = podcastRepo.updateFeed(feedId, JSONObject(patchJson))
            call.resolve(JSObject().put("feed", feed?.let { feedJson(it) }))
        }
    }

    @PluginMethod
    fun removePodcastFeed(call: PluginCall) {
        val feedId = call.getString("feedId")
        if (feedId.isNullOrEmpty()) {
            call.reject("feedId required")
            return
        }
        io(call) {
            call.resolve(JSObject().put("removed", podcastRepo.removeFeed(feedId)))
        }
    }

    @PluginMethod
    fun setPodcastEpisodePlayed(call: PluginCall) {
        val id = call.getString("episodeId")
        val played = call.getBoolean("played") ?: false
        if (id.isNullOrEmpty()) {
            call.reject("episodeId required")
            return
        }
        io(call) {
            val episode = podcastRepo.setPlayed(id, played)
            call.resolve(JSObject().put("episode", episode?.let { episodeJson(it) }))
        }
    }

    @PluginMethod
    fun podcastDirectoryStatus(call: PluginCall) {
        call.resolve(JSObject().put("configured", podcastCredentials.configured()).put("provider", "podcast-index"))
    }

    @PluginMethod
    fun setPodcastIndexCredentials(call: PluginCall) {
        val apiKey = call.getString("apiKey")
        val secret = call.getString("secret")
        if (apiKey.isNullOrEmpty() || secret.isNullOrEmpty()) {
            call.reject("apiKey and secret required")
            return
        }
        podcastCredentials.save(apiKey, secret)
        call.resolve(JSObject().put("configured", true).put("provider", "podcast-index"))
    }

    @PluginMethod
    fun clearPodcastIndexCredentials(call: PluginCall) {
        podcastCredentials.clear()
        call.resolve()
    }

    @PluginMethod
    fun podcastIndexSearch(call: PluginCall) {
        val query = call.getString("query")
        if (query.isNullOrEmpty()) {
            call.reject("query required")
            return
        }
        val credentials = podcastCredentials.load()
            ?: run { call.reject("Podcast Index is not configured"); return }
        io(call) {
            val feeds = podcastTransport.searchIndex(credentials.first, credentials.second, query)
            val results = JSArray()
            for (index in 0 until feeds.length()) {
                val item = feeds.optJSONObject(index) ?: continue
                val categories = JSArray()
                item.optJSONObject("categories")?.let { cat ->
                    cat.keys().forEach { key -> categories.put(cat.optString(key)) }
                }
                results.put(
                    JSObject()
                        .put("feedUrl", item.optString("url"))
                        .put("title", item.optString("title"))
                        .put("author", item.optString("author").takeIf { it.isNotEmpty() })
                        .put("descriptionText", item.optString("description").takeIf { it.isNotEmpty() })
                        .put("artworkUrl", item.optString("artwork").takeIf { it.isNotEmpty() })
                        .put("episodeCount", if (item.has("episodeCount")) item.optInt("episodeCount") else null)
                        .put("explicit", item.optBoolean("explicit"))
                        .put("podcastIndexId", if (item.has("id")) item.optLong("id") else null)
                        .put("categories", categories),
                )
            }
            call.resolve(JSObject().put("results", results))
        }
    }

    private fun feedJson(record: PodcastFeedRecord): JSObject {
        val feed = record.feed
        return JSObject()
            .put("id", feed.id)
            .put("feedUrl", feed.feedUrl)
            .put("siteUrl", feed.siteUrl)
            .put("title", feed.title)
            .put("author", feed.author)
            .put("descriptionText", feed.descriptionText)
            .put("imageUrl", feed.imageUrl)
            .put("artworkUrl", feed.artworkPath?.let { LocalMediaServer.localUri(context, File(it)) })
            .put("language", feed.language)
            .put("explicit", feed.explicit)
            .put("categories", JSONArray(feed.categoriesJson ?: "[]"))
            .put("subscribed", feed.subscribed)
            .put("refreshIntervalMinutes", feed.refreshIntervalMinutes)
            .put("defaultSpeed", feed.defaultSpeed)
            .put("skipIntroSeconds", feed.skipIntroSeconds)
            .put("skipOutroSeconds", feed.skipOutroSeconds)
            .put("autoQueue", feed.autoQueue)
            .put("episodeSort", feed.episodeSort)
            .put("defaultMediaForm", feed.defaultMediaForm)
            .put("lastFetchedAt", feed.lastFetchedAt)
            .put("lastSuccessAt", feed.lastSuccessAt)
            .put("etag", feed.etag)
            .put("lastModified", feed.lastModified)
            .put("fetchError", feed.fetchError)
            .put("unplayedCount", record.unplayed)
            .put("newEpisodeCount", record.newEpisodes)
    }

    private fun episodeJson(record: PodcastEpisodeRecord): JSObject {
        val episode = record.episode
        return trackJson(record.media)
            .put("episodeId", episode.id)
            .put("feedId", episode.feedId)
            .put("feedTitle", record.feedTitle)
            .put("guid", episode.guid)
            .put("descriptionText", episode.descriptionText)
            .put("links", JSONArray(episode.linksJson ?: "[]"))
            .put("link", episode.link)
            .put("publishedAt", episode.publishedAt)
            .put("seasonNo", episode.seasonNo)
            .put("episodeNo", episode.episodeNo)
            .put("episodeType", episode.episodeType)
            .put("explicit", episode.explicit)
            .put("enclosureUrl", episode.enclosureUrl)
            .put("enclosureType", episode.enclosureType)
            .put("chaptersUrl", episode.chaptersUrl)
            .put("transcriptUrl", episode.transcriptUrl)
            .put("transcriptType", episode.transcriptType)
            .put("mediaForm", episode.mediaForm)
            .put("alternates", runCatching { JSONArray(episode.alternatesJson ?: "[]") }.getOrElse { JSONArray() })
            .put("posterUrl", episode.posterUrl)
            .put("videoWidth", episode.videoWidth)
            .put("videoHeight", episode.videoHeight)
            .put("playbackSpeed", episode.playbackSpeed)
            .put("resumePositionMs", episode.resumePositionMs)
            .put("played", episode.played)
            .put("completed", episode.completed)
            .put("playCount", episode.playCount)
            .put("lastPlayedAt", episode.lastPlayedAt)
    }

    // ---------------------------------------------------------------- playback


    /**
     * Resolves what the player should load: a pinned download, the rolling cache,
     * an imported library file, or the authenticated Jellyfin stream URL.
     */
    @PluginMethod
    fun playbackUrl(call: PluginCall) {
        val trackId = call.getString("trackId") ?: ""
        if (trackId.isEmpty()) { call.reject("trackId required"); return }
        val budget = call.getLong("budgetBytes") ?: DEFAULT_CACHE_BUDGET
        io(call) {
            val track = dao.getById(trackId)
            val local = downloads.verifiedFile(trackId) ?: cache.lookup(trackId)
                ?: track?.let { StreamFailover.alternates(dao, it) }
                    ?.firstNotNullOfOrNull { downloads.verifiedFile(it.id) ?: cache.lookup(it.id) }
            if (local != null) {
                call.resolve(JSObject().put("url", LocalMediaServer.localUri(context, local)).put("local", true))
                return@io
            }
            val url = when {
                track == null -> null
                track.sourceKind.startsWith("jellyfin") -> StreamFailover.remoteUrl(context, dao, track)
                track.sourceKind == "podcast" && (track.path.startsWith("http://") || track.path.startsWith("https://")) -> track.path
                else -> File(track.path).takeIf { it.isFile }?.let { LocalMediaServer.localUri(context, it) }
            }
            if (url == null) {
                call.resolve(JSObject().put("url", null as Any?).put("local", false))
                return@io
            }
            val isRemote = track != null && (track.sourceKind.startsWith("jellyfin") || track.sourceKind == "podcast")
            call.resolve(JSObject().put("url", url).put("local", !isRemote))
            if (isRemote && budget > 0) {
                background { cache.prefetch(trackId, budget) }
            }
        }
    }

    /** Song radio: the seed first, then similar songs (Jellyfin instant mix, topped up locally). */
    @PluginMethod
    fun radio(call: PluginCall) {
        val trackId = call.getString("trackId") ?: ""
        if (trackId.isEmpty()) { call.reject("trackId required"); return }
        val limit = (call.getInt("limit") ?: 50).coerceIn(1, 200)
        io(call) {
            val result = net.christopherrutherford.statocyst.radio.RadioBuilder(context).build(trackId, limit)
            if (result == null) {
                call.reject("Track not found")
                return@io
            }
            val ids = JSArray()
            result.trackIds.forEach { ids.put(it) }
            call.resolve(JSObject().put("trackIds", ids).put("source", result.source))
        }
    }

    // ------------------------------------------------- native playback (S2)
    //
    // The ExoPlayer in PlaybackService owns audio, the queue, shuffle and repeat.
    // The WebView drives it through a MediaController and mirrors its state from
    // the playerState / playerQueue / playerPosition events below.

    private val mainHandler = Handler(Looper.getMainLooper())
    private var controller: MediaController? = null
    private var controllerFuture: ListenableFuture<MediaController>? = null
    private val pendingWork = mutableListOf<(MediaController) -> Unit>()
    private var ticking = false

    private var wasFinished = false
    private val downloadQueueListener: (QueueSnapshot) -> Unit = { snapshot ->
        emit("downloadQueue", queueSnapshotJson(snapshot))
        if (snapshot.finished && !wasFinished) notifyCacheChanged()
        wasFinished = snapshot.finished
    }

    override fun load() {
        super.load()
        DownloadCenter.queue(context).addListener(downloadQueueListener)
        connectController()
        io {
            if (importer.backfillArt() > 0) {
                PlaybackService.onCatalogChanged()
                emit("libraryChanged", JSObject())
            }
        }
        PlaybackService.favoritesListener = { ids ->
            emit("favoritesChanged", JSObject().put("favorites", JSArray(ids)))
        }
    }

    override fun handleOnDestroy() {
        ioPool.shutdownNow()
        prefetchPool.shutdownNow()
        DownloadCenter.queue(context).removeListener(downloadQueueListener)
        PlaybackService.favoritesListener = null
        mainHandler.removeCallbacksAndMessages(null)
        controllerFuture?.let { MediaController.releaseFuture(it) }
        controller = null
        super.handleOnDestroy()
    }

    /** The WebView may have been paused while the native player kept going. */
    override fun handleOnResume() {
        super.handleOnResume()
        VideoPresentation.onHostResumed()
        controller?.let {
            VideoPresentation.applyTrackSelection(it)
            if (VideoPresentation.canShowVideo()) VideoPresentation.attach(activity, it)
            emitState(it)
            emitQueue(it)
        }
    }

    override fun handleOnPause() {
        super.handleOnPause()
        // Background/screen-off keeps audio; only the surface goes away. PiP keeps it.
        VideoPresentation.onHostPaused(activity, controller)
    }

    private fun connectController() {
        if (controllerFuture != null) return
        val token = SessionToken(context, ComponentName(context, PlaybackService::class.java))
        val future = MediaController.Builder(context, token).buildAsync()
        controllerFuture = future
        future.addListener({
            try {
                val c = future.get()
                controller = c
                c.addListener(playerListener)
                pendingWork.toList().also { pendingWork.clear() }.forEach { it(c) }
                emitState(c)
                emitQueue(c)
            } catch (e: Exception) {
                android.util.Log.w("StatocystPlugin", "media controller connect failed", e)
                controllerFuture = null
                pendingWork.clear()
            }
        }, ContextCompat.getMainExecutor(context))
    }

    /** Runs [block] on the main thread once the controller is connected. */
    private fun withController(call: PluginCall?, block: (MediaController) -> Unit) {
        mainHandler.post {
            val c = controller
            try {
                if (c != null) {
                    block(c)
                } else {
                    pendingWork.add { block(it) }
                    connectController()
                }
            } catch (e: Exception) {
                android.util.Log.w("StatocystPlugin", "controller call failed", e)
                call?.reject(e.message ?: "playback error")
            }
        }
    }

    private var lastQueueCount = -1
    private var lastQueueCurrent: String? = null

    /** Set while the user explicitly chose audio-only for the current entry. */
    private var suppressAutoVideoFor: String? = null

    private val playerListener = object : Player.Listener {
        override fun onVideoSizeChanged(videoSize: androidx.media3.common.VideoSize) {
            // Letterbox inside the stage instead of stretching non-16:9 video.
            VideoPresentation.configure(
                mode = null,
                videoWidth = videoSize.width,
                videoHeight = videoSize.height,
            )
        }

        override fun onEvents(player: Player, events: Player.Events) {
            val c = player as? MediaController ?: return
            if (events.containsAny(
                    Player.EVENT_PLAYBACK_STATE_CHANGED,
                    Player.EVENT_PLAY_WHEN_READY_CHANGED,
                    Player.EVENT_IS_PLAYING_CHANGED,
                    Player.EVENT_MEDIA_ITEM_TRANSITION,
                    Player.EVENT_SHUFFLE_MODE_ENABLED_CHANGED,
                    Player.EVENT_REPEAT_MODE_CHANGED,
                    Player.EVENT_PLAYER_ERROR,
                    Player.EVENT_POSITION_DISCONTINUITY,
                )
            ) {
                emitState(c)
            }
            // Timeline events fire for buffering/duration updates too. Re-sending
            // a large podcast queue on every one of them made the WebView stutter.
            val currentId = c.currentMediaItem?.mediaId
            if (c.mediaItemCount != lastQueueCount || currentId != lastQueueCurrent) {
                lastQueueCount = c.mediaItemCount
                lastQueueCurrent = currentId
                emitQueue(c)
            }
            if (events.contains(Player.EVENT_MEDIA_ITEM_TRANSITION)) {
                val form = QueueItems.mediaFormOf(c.currentMediaItem)
                if (suppressAutoVideoFor != null && suppressAutoVideoFor != currentId) {
                    suppressAutoVideoFor = null
                }
                val keepAudioOnly = currentId != null && currentId == suppressAutoVideoFor
                if (!keepAudioOnly && form == "video") {
                    // A video episode is the default presentation now. The user
                    // can still switch this episode to audio-only.
                    VideoPresentation.configure(VideoPresentation.MODE_VIDEO, form)
                } else {
                    VideoPresentation.configure(null, form)
                }
                VideoPresentation.applyTrackSelection(c)
                if (VideoPresentation.canShowVideo()) {
                    VideoPresentation.attach(activity, c)
                } else {
                    VideoPresentation.detach(c)
                }
            }
            if (c.isPlaying) startTicker()
        }
    }

    private companion object {
        const val UPCOMING_LIMIT = 50
    }

    private fun startTicker() {
        if (ticking) return
        ticking = true
        mainHandler.post(object : Runnable {
            override fun run() {
                val c = controller
                if (c == null || !c.isPlaying) {
                    ticking = false
                    return
                }
                notifyListeners(
                    "playerPosition",
                    JSObject().put("positionMs", c.currentPosition).put("durationMs", durationOf(c)),
                )
                mainHandler.postDelayed(this, 500)
            }
        })
    }

    private fun durationOf(c: MediaController): Long =
        if (c.duration == C.TIME_UNSET) 0L else c.duration

    private fun stateName(c: MediaController): String = when {
        PlaybackService.networkHold -> "waiting-network"
        c.playerError != null -> "error"
        c.mediaItemCount == 0 -> "idle"
        c.playbackState == Player.STATE_ENDED -> "ended"
        c.isPlaying -> "playing"
        c.playbackState == Player.STATE_BUFFERING -> if (c.playWhenReady) "buffering" else "paused"
        c.playbackState == Player.STATE_READY -> if (c.playWhenReady) "playing" else "paused"
        else -> "paused"
    }

    private fun stateJson(c: MediaController): JSObject = JSObject()
        .put("state", stateName(c))
        .put("entryId", c.currentMediaItem?.mediaId)
        .put("trackId", c.currentMediaItem?.let { QueueItems.trackIdOf(it) })
        .put("positionMs", c.currentPosition.coerceAtLeast(0))
        .put("durationMs", durationOf(c))
        .put("shuffle", c.shuffleModeEnabled)
        .put("repeat", repeatName(c.repeatMode))
        .put("rate", c.playbackParameters.speed)
        .put("error", c.playerError?.errorCodeName)
        .put("mediaForm", QueueItems.mediaFormOf(c.currentMediaItem))
        .put("presentation", VideoPresentation.mode)
        .put("videoAvailable", QueueItems.videoAvailableOf(c.currentMediaItem))
        .put("upcoming", upcomingJson(c))

    /** Entry ids that play after the current one, in the player's shuffled order; null when not shuffling. */
    private fun upcomingJson(c: MediaController): JSArray? {
        if (!c.shuffleModeEnabled || c.mediaItemCount == 0) return null
        val timeline = c.currentTimeline
        val ids = JSArray()
        var i = timeline.getNextWindowIndex(c.currentMediaItemIndex, Player.REPEAT_MODE_OFF, true)
        var guard = 0
        while (i != C.INDEX_UNSET && guard++ < UPCOMING_LIMIT) {
            ids.put(c.getMediaItemAt(i).mediaId)
            i = timeline.getNextWindowIndex(i, Player.REPEAT_MODE_OFF, true)
        }
        return ids
    }

    private fun queueJson(c: MediaController): JSObject {
        val entries = JSArray()
        for (i in 0 until c.mediaItemCount) {
            val item = c.getMediaItemAt(i)
            entries.put(JSObject().put("entryId", item.mediaId).put("trackId", QueueItems.trackIdOf(item)))
        }
        return JSObject()
            .put("entries", entries)
            .put("currentEntryId", c.currentMediaItem?.mediaId)
            .put("upcoming", upcomingJson(c))
    }

    private fun emitState(c: MediaController) = notifyListeners("playerState", stateJson(c))

    private fun emitQueue(c: MediaController) = notifyListeners("playerQueue", queueJson(c))

    private fun repeatName(mode: Int): String = when (mode) {
        Player.REPEAT_MODE_ALL -> "all"
        Player.REPEAT_MODE_ONE -> "one"
        else -> "off"
    }

    private fun repeatMode(name: String?): Int = when (name) {
        "all" -> Player.REPEAT_MODE_ALL
        "one" -> Player.REPEAT_MODE_ONE
        else -> Player.REPEAT_MODE_OFF
    }

    private fun slotsFrom(array: JSONArray?): List<MediaItem> {
        array ?: return emptyList()
        return (0 until array.length()).map {
            val o = array.getJSONObject(it)
            QueueItems.placeholder(o.getString("entryId"), o.getString("trackId"))
        }
    }

    /**
     * Replaces the queue. With [keepCurrent] the item that is playing now stays
     * untouched (no audio glitch) and only its neighbours are swapped, which is
     * how queue edits made in the UI are pushed down.
     */
    @PluginMethod
    fun setQuality(call: PluginCall) {
        AdaptiveQuality.setPreference(context, if (call.getString("quality") == "auto") "auto" else "lossless")
        PlaybackService.onQualityChanged()
        call.resolve()
    }

    @PluginMethod
    fun setQueue(call: PluginCall) {
        val entries = slotsFrom(call.getArray("entries"))
        val currentEntryId = call.getString("currentEntryId")
        val startPositionMs = call.getLong("startPositionMs") ?: 0L
        val play = call.getBoolean("play") ?: false
        val keepCurrent = call.getBoolean("keepCurrent") ?: false
        call.getString("quality")?.let { AdaptiveQuality.setPreference(context, it) }
        call.getLong("cacheBudgetBytes")?.let {
            context.getSharedPreferences("statocyst", android.content.Context.MODE_PRIVATE)
                .edit().putLong("cache_budget_bytes", it).apply()
        }
        withController(call) { c ->
            val currentIdx = entries.indexOfFirst { it.mediaId == currentEntryId }
            val playingId = c.currentMediaItem?.mediaId
            if (keepCurrent && playingId != null && playingId == currentEntryId && currentIdx >= 0) {
                val at = c.currentMediaItemIndex
                // Resolving sources is asynchronous. Removing the tail first leaves
                // the player with no Next action if the song ends during resolution.
                val old = List(c.mediaItemCount) { c.getMediaItemAt(it).mediaId }
                val edits = QueueContinuity.edits(old, entries.map { it.mediaId }, at, currentIdx)
                for (edit in edits) {
                    c.replaceMediaItems(edit.from, edit.until, entries.subList(edit.sourceFrom, edit.sourceUntil))
                }
            } else if (entries.isEmpty()) {
                c.clearMediaItems()
            } else {
                c.setMediaItems(entries, currentIdx.coerceAtLeast(0), startPositionMs)
                c.prepare()
                if (play) c.play()
            }
            call.resolve()
        }
    }

    @PluginMethod
    fun play(call: PluginCall) {
        withController(call) { c ->
            if (c.playbackState == Player.STATE_IDLE) c.prepare()
            if (c.playbackState == Player.STATE_ENDED) c.seekTo(0)
            c.play()
            call.resolve()
        }
    }

    @PluginMethod
    fun pause(call: PluginCall) {
        withController(call) { it.pause(); call.resolve() }
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        withController(call) { it.stop(); it.clearMediaItems(); call.resolve() }
    }

    @PluginMethod
    fun skipNext(call: PluginCall) {
        withController(call) { it.seekToNextMediaItem(); it.play(); call.resolve() }
    }

    @PluginMethod
    fun skipPrevious(call: PluginCall) {
        withController(call) { c ->
            // Within the first seconds, step back a track; otherwise restart this one.
            if (net.christopherrutherford.statocyst.media.QueueNavigation.shouldRestart(c.currentPosition, c.hasPreviousMediaItem())) {
                c.seekTo(0)
            } else {
                c.seekToPreviousMediaItem()
            }
            c.play()
            call.resolve()
        }
    }

    @PluginMethod
    fun playEntry(call: PluginCall) {
        val entryId = call.getString("entryId") ?: run { call.reject("entryId required"); return }
        withController(call) { c ->
            val idx = (0 until c.mediaItemCount).firstOrNull { c.getMediaItemAt(it).mediaId == entryId }
            if (idx == null) {
                call.reject("entry not found")
            } else {
                c.seekTo(idx, 0)
                if (c.playbackState == Player.STATE_IDLE) c.prepare()
                c.play()
                call.resolve()
            }
        }
    }

    @PluginMethod
    fun seekTo(call: PluginCall) {
        val positionMs = call.getLong("positionMs") ?: 0L
        withController(call) { it.seekTo(positionMs.coerceAtLeast(0)); call.resolve() }
    }

    @PluginMethod
    fun setShuffle(call: PluginCall) {
        val enabled = call.getBoolean("enabled") ?: false
        withController(call) { it.shuffleModeEnabled = enabled; call.resolve() }
    }

    @PluginMethod
    fun setRepeat(call: PluginCall) {
        val mode = repeatMode(call.getString("mode"))
        withController(call) { it.repeatMode = mode; call.resolve() }
    }

    @PluginMethod
    fun setRate(call: PluginCall) {
        val rate = (call.getFloat("rate") ?: 1f).coerceIn(0.5f, 3f)
        withController(call) { it.setPlaybackSpeed(rate); call.resolve() }
    }

    @PluginMethod
    fun setVolume(call: PluginCall) {
        val volume = (call.getFloat("volume") ?: 1f).coerceIn(0f, 1f)
        val muted = call.getBoolean("muted") ?: false
        withController(call) { it.volume = if (muted) 0f else volume; call.resolve() }
    }

    /** Current native player state + queue, used by the WebView on startup. */
    @PluginMethod
    fun getPlaybackState(call: PluginCall) {
        withController(call) { c ->
            call.resolve(JSObject().put("state", stateJson(c)).put("queue", queueJson(c)))
        }
    }

    // ------------------------------------------------------- video presentation
    //
    // The Media3 service player stays the only engine and the only media session.
    // These methods attach/detach the one native surface and request native PiP.

    @PluginMethod
    fun setPresentation(call: PluginCall) {
        val requested = call.getString("mode")
        val width = call.getInt("videoWidth")
        val height = call.getInt("videoHeight")
        val poster = call.getString("posterUrl")
        withController(call) { c ->
            val wantVideo = requested == "video"
            if (wantVideo && !QueueItems.videoAvailableOf(c.currentMediaItem)) {
                call.reject("This episode has no video presentation", "UNSUPPORTED_MEDIA")
                return@withController
            }
            videoBoundsFrom(call)
            // Audio+video feeds publish both forms. Switch the one player to the
            // requested form without creating a second queue or session.
            switchMediaForm(c, if (wantVideo) "video" else "audio")
            VideoPresentation.configure(
                mode = requested,
                mediaForm = QueueItems.mediaFormOf(c.currentMediaItem),
                videoWidth = width,
                videoHeight = height,
                posterUrl = poster,
            )
            VideoPresentation.applyTrackSelection(c)
            if (VideoPresentation.canShowVideo()) {
                VideoPresentation.attach(activity, c)
            } else {
                VideoPresentation.detach(c)
            }
            // The state event can otherwise arrive before the form switch and
            // leave the renderer showing audio-only metadata for a video episode.
            emitState(c)
            call.resolve(presentationJson())
        }
    }

    /** Reads the renderer's stage rect (physical pixels) when it supplied one. */
    private fun videoBoundsFrom(call: PluginCall): Boolean {
        val left = call.getInt("left") ?: return false
        val top = call.getInt("top") ?: return false
        val width = call.getInt("width") ?: return false
        val height = call.getInt("height") ?: return false
        return VideoPresentation.setBounds(left, top, width, height)
    }

    /**
     * Replaces the current item URI with the requested alternate while preserving
     * the current position, playback state and media id. No second player.
     */
    private fun switchMediaForm(controller: MediaController, form: String) {
        val current = controller.currentMediaItem ?: return
        // Remember an explicit audio-only choice so the item replacement's
        // transition event does not immediately turn video back on.
        suppressAutoVideoFor = if (form == "audio") current.mediaId else null
        if (QueueItems.mediaFormOf(current) == form) return
        val alternates = QueueItems.alternatesOf(current) ?: return
        val array = runCatching { JSONArray(alternates) }.getOrNull() ?: return
        var url: String? = null
        for (index in 0 until array.length()) {
            val entry = array.optJSONObject(index) ?: continue
            if (entry.optString("form") == form) {
                val candidate = entry.optString("url")
                if (candidate.startsWith("http://") || candidate.startsWith("https://")) {
                    url = candidate
                    break
                }
            }
        }
        val target = url ?: return
        val position = controller.currentPosition.coerceAtLeast(0)
        val wasPlaying = controller.playWhenReady
        val metadata = current.mediaMetadata.buildUpon()
            .setExtras(android.os.Bundle(current.mediaMetadata.extras ?: android.os.Bundle()).apply {
                putString(QueueItems.EXTRA_MEDIA_FORM, form)
                putBoolean(QueueItems.EXTRA_VIDEO_AVAILABLE, true)
            })
            .build()
        val replacement = current.buildUpon()
            .setUri(android.net.Uri.parse(target))
            .setMediaMetadata(metadata)
            .build()
        runCatching {
            controller.replaceMediaItem(controller.currentMediaItemIndex, replacement)
            controller.seekTo(position)
            controller.prepare()
            if (wasPlaying) controller.play()
        }
    }

    @PluginMethod
    fun attachVideoSurface(call: PluginCall) {
        withController(call) { c ->
            videoBoundsFrom(call)
            VideoPresentation.setHostActive(true)
            VideoPresentation.applyTrackSelection(c)
            val attached = VideoPresentation.attach(activity, c)
            call.resolve(presentationJson().put("attached", attached))
        }
    }

    /** Repositions the existing surface after a scroll/resize; never reattaches. */
    @PluginMethod
    fun updateVideoSurface(call: PluginCall) {
        withController(call) { c ->
            videoBoundsFrom(call)
            if (VideoPresentation.canShowVideo()) VideoPresentation.setHostActive(true)
            if (VideoPresentation.canShowVideo() && VideoPresentation.attached) {
                VideoPresentation.attach(activity, c)
            }
            call.resolve(presentationJson())
        }
    }

    @PluginMethod
    fun detachVideoSurface(call: PluginCall) {
        withController(call) { c ->
            VideoPresentation.setHostActive(false)
            VideoPresentation.detach(c)
            call.resolve(presentationJson().put("attached", false))
        }
    }

    @PluginMethod
    fun enterPictureInPicture(call: PluginCall) {
        mainHandler.post {
            val supported = VideoPresentation.pipSupported(activity)
            val entered = VideoPresentation.enterPip(activity)
            call.resolve(
                JSObject()
                    .put("entered", entered)
                    .put("supported", supported)
                    .put("reason", when {
                        !supported -> "This device does not support picture-in-picture"
                        VideoPresentation.mediaForm != "video" -> "Not a video episode"
                        VideoPresentation.mode != VideoPresentation.MODE_VIDEO -> "Audio-only presentation"
                        !entered -> "Picture-in-picture could not be started"
                        else -> null
                    }),
            )
        }
    }

    @PluginMethod
    fun getVideoPresentation(call: PluginCall) {
        call.resolve(presentationJson().put("pipSupported", VideoPresentation.pipSupported(activity)))
    }

    private fun presentationJson(): JSObject {
        val state = VideoPresentation.state()
        return JSObject()
            .put("presentation", state["presentation"])
            .put("mediaForm", state["mediaForm"])
            .put("attached", state["attached"])
            .put("videoWidth", state["videoWidth"])
            .put("videoHeight", state["videoHeight"])
            .put("posterUrl", state["posterUrl"])
    }

    @PluginMethod
    fun dbCount(call: PluginCall) {
        io(call) { call.resolve(JSObject().put("count", dao.count())) }
    }

    // ------------------------------------------------------------- downloads

    @PluginMethod
    fun downloadTrack(call: PluginCall) {
        val trackId = call.getString("trackId") ?: ""
        if (trackId.isEmpty()) { call.reject("trackId required"); return }
        io(call) {
            try {
                val profile = DownloadProfile.from(call.getString("profile"))
                val allowLocal = call.getBoolean("allowLocalNetwork") ?: podcastAllowLocal()
                val outcome = downloads.download(trackId, profile, allowLocal) { received, total, done, error ->
                    emit("downloadProgress", JSObject()
                        .put("trackId", trackId)
                        .put("receivedBytes", received)
                        .put("totalBytes", total)
                        .put("done", done)
                        .put("error", error))
                }
                call.resolve(downloadSummary(outcome.entity))
                notifyCacheChanged()
            } catch (error: Exception) {
                emit("downloadProgress", JSObject()
                    .put("trackId", trackId)
                    .put("receivedBytes", 0)
                    .put("totalBytes", null as Any?)
                    .put("done", true)
                    .put("error", error.message))
                call.reject(error.message ?: "Download failed", error)
            }
        }
    }

    /** Queues tracks on the native download queue (foreground service, retries, resume). */
    @PluginMethod
    fun enqueueDownloads(call: PluginCall) {
        val ids = call.getArray("trackIds")?.toList<String>().orEmpty().filter { it.isNotBlank() }
        if (ids.isEmpty()) { call.reject("trackIds required"); return }
        val wifiOnly = call.getBoolean("wifiOnly") ?: true
        val quota = call.getLong("quotaBytes") ?: 0L
        val profile = DownloadProfile.from(call.getString("profile"))
        val allowLocal = call.getBoolean("allowLocalNetwork") ?: podcastAllowLocal()
        DownloadCenter.setPolicy(context, wifiOnly, quota)
        io(call) {
            val tracks = ids.mapNotNull { dao.getById(it) }
            val requested = tracks.sumOf {
                DownloadPolicy.estimateBytes(it.sizeBytes, it.bitrate, it.durationMs, profile)
            }
            val pinned = downloads.stats().second
            val free = StatFs(context.filesDir.absolutePath).availableBytes
            val decision = DownloadPolicy.admit(requested, pinned, free, quota)
            if (!decision.allowed) {
                call.reject(decision.reason ?: "Not enough space for these downloads", "DOWNLOAD_POLICY")
                return@io
            }
            val added = DownloadCenter.enqueue(context, ids, profile, allowLocal)
            call.resolve(queueSnapshotJson(DownloadCenter.queue(context).snapshot()).put("added", added))
        }
    }

    /** Applies the Wi-Fi/pin-limit policy to a queue that is already waiting. */
    @PluginMethod
    fun setDownloadPolicy(call: PluginCall) {
        DownloadCenter.setPolicy(
            context,
            call.getBoolean("wifiOnly") ?: true,
            call.getLong("quotaBytes") ?: 0L,
        )
        call.resolve()
    }

    @PluginMethod
    fun cancelDownloads(call: PluginCall) {
        DownloadCenter.queue(context).cancelAll()
        call.resolve(queueSnapshotJson(DownloadCenter.queue(context).snapshot()))
    }

    @PluginMethod
    fun retryFailedDownloads(call: PluginCall) {
        val queue = DownloadCenter.queue(context)
        val retried = queue.retryFailed()
        if (retried > 0) net.christopherrutherford.statocyst.downloads.DownloadService.start(context)
        call.resolve(queueSnapshotJson(queue.snapshot()).put("added", retried))
    }

    @PluginMethod
    fun dismissDownloads(call: PluginCall) {
        val queue = DownloadCenter.queue(context)
        queue.dismiss()
        call.resolve(queueSnapshotJson(queue.snapshot()))
    }

    @PluginMethod
    fun getDownloadQueue(call: PluginCall) {
        call.resolve(queueSnapshotJson(DownloadCenter.queue(context).snapshot()))
    }

    private fun queueSnapshotJson(snapshot: QueueSnapshot): JSObject = JSObject()
        .put("total", snapshot.total)
        .put("done", snapshot.done)
        .put("failed", snapshot.failed)
        .put("pending", snapshot.pending)
        .put("finished", snapshot.finished)
        .put("receivedBytes", snapshot.receivedBytes)
        .put("totalBytes", snapshot.totalBytes)
        .put("sizesKnown", snapshot.sizesKnown)
        .put("entries", JSArray(snapshot.entries.map { e ->
            JSObject()
                .put("trackId", e.trackId)
                .put("state", e.state.name.lowercase())
                .put("receivedBytes", e.receivedBytes)
                .put("totalBytes", e.totalBytes)
                .put("attempt", e.attempt)
                .put("error", e.error)
                .put("waitingReason", e.waitingReason)
                .put("progressPercent", e.progressPercent)
        }))

    @PluginMethod
    fun removeDownload(call: PluginCall) {
        val trackId = call.getString("trackId") ?: ""
        if (trackId.isEmpty()) { call.reject("trackId required"); return }
        io(call) {
            val removed = downloads.remove(trackId)
            call.resolve(JSObject().put("removed", removed))
        }
    }

    @PluginMethod
    fun listDownloads(call: PluginCall) {
        io(call) {
            val forms = dao.getAll().associate { it.id to it.mediaForm }
            val array = JSArray(downloads.list().map { downloadJson(it, forms[it.trackId]) })
            call.resolve(JSObject().put("downloads", array))
        }
    }

    @PluginMethod
    fun downloadStats(call: PluginCall) {
        io(call) {
            val (count, bytes) = downloads.stats()
            call.resolve(JSObject().put("count", count).put("totalBytes", bytes))
        }
    }

    // ----------------------------------------------------------------- cache

    @PluginMethod
    fun cacheStats(call: PluginCall) {
        val budget = call.getLong("budgetBytes") ?: DEFAULT_CACHE_BUDGET
        io(call) {
            val stats = cache.stats(budget)
            call.resolve(
                JSObject()
                    .put("bytes", stats.bytes)
                    .put("budgetBytes", stats.budgetBytes)
                    .put("entries", stats.entries)
                    .put("pressure", stats.pressure),
            )
        }
    }

    @PluginMethod
    fun cacheClear(call: PluginCall) {
        io(call) { call.resolve(JSObject().put("removed", cache.clear())) }
    }

    @PluginMethod
    fun cacheReconcile(call: PluginCall) {
        io(call) {
            val (removedEntries, removedOrphans) = cache.reconcile()
            call.resolve(
                JSObject().put("removedEntries", removedEntries).put("removedOrphans", removedOrphans),
            )
        }
    }

    @PluginMethod
    fun prefetchTracks(call: PluginCall) {
        val ids = call.getArray("trackIds")?.toList<String>().orEmpty()
        if (ids.isEmpty()) { call.resolve(); return }
        val budget = call.getLong("budgetBytes") ?: DEFAULT_CACHE_BUDGET
        // A bounded lookahead: only prefetch while there is budget headroom.
        background {
            for (id in ids.take(3)) {
                if (cache.budget(budget) <= 0) break
                cache.prefetch(id, budget)
            }
        }
        call.resolve()
    }

    // ---------------------------------------------------------------- import

    @PluginMethod
    fun pickFiles(call: PluginCall) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "audio/*"
            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        }
        startActivityForResult(call, intent, "filesPicked")
    }

    @ActivityCallback
    private fun filesPicked(call: PluginCall?, result: androidx.activity.result.ActivityResult) {
        if (call == null) return
        if (result.resultCode != Activity.RESULT_OK) {
            call.resolve(emptyImport(cancelled = true))
            return
        }
        val uris = mutableListOf<Uri>()
        val data = result.data
        val clip = data?.clipData
        if (clip != null) {
            for (index in 0 until clip.itemCount) uris.add(clip.getItemAt(index).uri)
        } else if (data?.data != null) {
            uris.add(data.data!!)
        }
        runImport(call, label = LibraryImporter.SOURCE_LABEL) { progress ->
            importer.importDocuments(uris) { scanned, imported -> progress(scanned, imported) }
        }
    }

    @PluginMethod
    fun pickFolder(call: PluginCall) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
        }
        startActivityForResult(call, intent, "folderPicked")
    }

    @ActivityCallback
    private fun folderPicked(call: PluginCall?, result: androidx.activity.result.ActivityResult) {
        if (call == null) return
        val tree = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || tree == null) {
            call.resolve(emptyImport(cancelled = true))
            return
        }
        try {
            context.contentResolver.takePersistableUriPermission(
                tree,
                Intent.FLAG_GRANT_READ_URI_PERMISSION,
            )
        } catch (_: SecurityException) {
            // The copy below is what matters; a persisted grant is a nicety.
        }
        runImport(call, label = LibraryImporter.SOURCE_LABEL) { progress ->
            importer.importTree(tree) { scanned, imported -> progress(scanned, imported) }
        }
    }

    @PluginMethod
    fun importPaths(call: PluginCall) {
        val paths = call.getArray("paths")?.toList<String>().orEmpty()
        if (paths.isEmpty()) { call.resolve(emptyImport(cancelled = true)); return }
        runImport(call, label = LibraryImporter.SOURCE_LABEL) { progress ->
            importer.importFiles(paths) { scanned, imported -> progress(scanned, imported) }
        }
    }

    @PluginMethod
    fun cancelImport(call: PluginCall) {
        importCancelled = true
        call.resolve()
    }

    private fun runImport(
        call: PluginCall,
        label: String,
        work: ((scanned: Int, imported: Int) -> Unit) -> LibraryImporter.Summary,
    ) {
        importCancelled = false
        io {
            try {
                val summary = work { scanned, imported ->
                    if (importCancelled) throw InterruptedException("Import cancelled")
                    emit("importProgress", JSObject().put("phase", "importing").put("scanned", scanned).put("imported", imported))
                }
                val tracks = JSArray(summary.imported.map(::trackJson))
                if (summary.imported.isNotEmpty()) PlaybackService.onCatalogChanged()
                call.resolve(
                    JSObject()
                        .put("sourceId", LibraryImporter.SOURCE_ID)
                        .put("sourceLabel", label)
                        .put("imported", summary.imported.size)
                        .put("duplicates", summary.duplicates)
                        .put("missing", summary.missing)
                        .put("rejected", JSArray(summary.rejected.map { (path, code) ->
                            JSObject().put("path", path).put("code", code).put("message", code)
                        }))
                        .put("tracks", tracks)
                        .put("cancelled", summary.cancelled),
                )
            } catch (error: Exception) {
                call.reject(error.message ?: "Import failed", error)
            }
        }
    }

    // --------------------------------------------------------------- session

    @PluginMethod
    fun saveSession(call: PluginCall) {
        val url = call.getString("url") ?: ""
        val userId = call.getString("userId") ?: ""
        val token = call.getString("token") ?: ""
        val serverId = call.getString("serverId")?.takeIf { it.isNotEmpty() } ?: url
        if (url.isEmpty() || token.isEmpty()) {
            call.reject("url and token required")
            return
        }
        JellyfinSessions.save(context, JellyfinSession(serverId, url, userId, token))
        call.resolve()
    }

    /** Lists stored sessions without their tokens: {sessions: [{serverId, url, userId, hasToken}]}. */
    @PluginMethod
    fun listSessions(call: PluginCall) {
        val sessions = org.json.JSONArray()
        for (session in JellyfinSessions.all(context)) {
            sessions.put(
                JSObject()
                    .put("serverId", session.serverId)
                    .put("url", session.url)
                    .put("userId", session.userId)
                    .put("hasToken", session.token.isNotEmpty()),
            )
        }
        call.resolve(JSObject().put("sessions", sessions))
    }

    /**
     * Returns one server's session including its token, for the account sync's token vault (the token is sealed
     * with the account vault key in the WebView and never stored there). Rejects when there is no session.
     */
    @PluginMethod
    fun getSession(call: PluginCall) {
        val serverId = call.getString("serverId") ?: ""
        val session = JellyfinSessions.get(context, serverId)
        if (session == null || session.token.isEmpty()) {
            call.reject("No session")
            return
        }
        call.resolve(
            JSObject()
                .put("serverId", session.serverId)
                .put("url", session.url)
                .put("userId", session.userId)
                .put("token", session.token),
        )
    }

    /** Forgets one server's session; its tracks stay so the user can sign back in. */
    @PluginMethod
    fun removeSession(call: PluginCall) {
        val serverId = call.getString("serverId") ?: ""
        if (serverId.isNotEmpty()) JellyfinSessions.remove(context, serverId)
        call.resolve()
    }

    @PluginMethod
    fun clearSession(call: PluginCall) {
        JellyfinSessions.clear(context)
        call.resolve()
    }

    /**
     * Removes a server for good: its session, its tracks and any downloads of them.
     * Tracks synced before multi-server carry no server id; once no session is left
     * they can only have come from the server being removed, so they go too.
     */
    @PluginMethod
    fun removeServerData(call: PluginCall) {
        val serverId = call.getString("serverId") ?: ""
        if (serverId.isEmpty()) {
            call.reject("serverId required")
            return
        }
        io(call) {
            JellyfinSessions.remove(context, serverId)
            val ids = dao.idsByServer(serverId).toMutableList()
            if (!JellyfinSessions.any(context)) ids += dao.unattributedRemoteIds()
            ids.forEach { runCatching { downloads.remove(it) } }
            ids.chunked(500).forEach { dao.deleteByIds(it) }
            PlaybackService.onCatalogChanged()
            call.resolve(JSObject().put("removed", ids.size))
        }
    }

    // ------------------------------------------------------------- Jellyfin

    @PluginMethod
    fun discoverServer(call: PluginCall) {
        val url = call.getString("url") ?: ""
        if (url.isEmpty()) { call.reject("url required"); return }
        io(call) {
            try {
                val info = JellyfinClient.discover(url)
                call.resolve(
                    JSObject()
                        .put("id", info.id)
                        .put("name", info.name)
                        .put("version", info.version)
                        .put("url", info.baseUrl),
                )
            } catch (error: java.io.IOException) {
                // A typo or offline device must fail here, not be saved as a
                // URL-only server that only breaks later during sign-in.
                call.reject(
                    "Could not reach that server. Check the address for typos and your connection.",
                    "UNREACHABLE",
                )
            }
        }
    }

    @PluginMethod
    fun login(call: PluginCall) {
        val url = call.getString("url") ?: ""
        val username = call.getString("username") ?: ""
        val password = call.getString("password") ?: ""
        if (url.isEmpty() || username.isEmpty()) {
            call.reject("url and username required")
            return
        }
        io(call) {
            val auth = JellyfinClient.authenticate(url, username, password)
            call.resolve(authJson(auth))
        }
    }

    @PluginMethod
    fun syncCatalog(call: PluginCall) {
        val url = call.getString("url") ?: ""
        val serverId = call.getString("serverId")?.takeIf { it.isNotEmpty() } ?: url
        // The renderer no longer holds the token; fall back to the stored session.
        val stored = JellyfinSessions.get(context, serverId)
        val userId = call.getString("userId")?.takeIf { it.isNotEmpty() } ?: stored?.userId ?: ""
        val token = call.getString("token")?.takeIf { it.isNotEmpty() } ?: stored?.token ?: ""
        val serverName = call.getString("serverName")?.takeIf { it.isNotBlank() } ?: "Jellyfin"
        if (url.isEmpty() || userId.isEmpty() || token.isEmpty()) {
            call.reject("url, userId, and token required")
            return
        }
        io(call) {
            var imported = 0
            var startIndex = 0
            val pageSize = 200
            var total = 0
            val seen = HashSet<String>()
            val albumArt = JellyfinAlbumArt(runCatching { JellyfinClient.listAlbums(url, userId, token) }.getOrDefault(emptyList()))
            do {
                val (items, totalCount) = JellyfinClient.listAudioItems(url, userId, token, startIndex, pageSize)
                total = totalCount
                for (item in items) {
                    val entity = scopedToServer(jellyfinEntity(item, serverId, serverName, albumArt))
                    dao.upsert(entity)
                    seen += entity.id
                    imported++
                }
                startIndex += items.size
            } while (startIndex < total && items.isNotEmpty())
            // Only a listing that ran to the end can say what is gone. Anything this server held
            // before and did not return now is deleted there, so it leaves the library too.
            var removed = 0
            if (seen.isNotEmpty() && startIndex >= total) {
                val gone = dao.idsByServer(serverId).filter { it !in seen }
                gone.forEach { runCatching { downloads.remove(it) } }
                gone.forEach { runCatching { cache.lookup(it)?.delete() } }
                gone.chunked(500).forEach { dao.deleteByIds(it) }
                removed = gone.size
            }
            if (imported > 0 || removed > 0) PlaybackService.onCatalogChanged()
            call.resolve(JSObject().put("imported", imported).put("total", total).put("removed", removed))
        }
    }

    /**
     * Native is authoritative for favorites once seeded, because the car can toggle them
     * while the WebView is not running. The web layer adopts this at startup.
     */
    @PluginMethod
    fun getBrowseAccess(call: PluginCall) {
        call.resolve(
            JSObject()
                .put("allowed", JSArray(BrowseAccess.allowed(context).sorted()))
                .put("denied", JSArray(BrowseAccess.denied(context))),
        )
    }

    @PluginMethod
    fun setBrowseAllowed(call: PluginCall) {
        val packageName = call.getString("packageName")
        if (packageName.isNullOrBlank()) {
            call.reject("packageName is required")
            return
        }
        BrowseAccess.setAllowed(context, packageName, call.getBoolean("allowed", true) ?: true)
        getBrowseAccess(call)
    }

    @PluginMethod
    fun getUserState(call: PluginCall) {
        io(call) {
            try {
                val seeded = context.getSharedPreferences("statocyst", android.content.Context.MODE_PRIVATE)
                    .getBoolean("user_state_seeded", false)
                val favorites = db.userDao().favorites().map { it.trackId }
                call.resolve(JSObject().put("seeded", seeded).put("favorites", JSArray(favorites)))
            } catch (error: Exception) {
                call.reject(error.message ?: "getUserState failed", error)
            }
        }
    }

    /**
     * Mirrors the web layer's favorites and playlists into Room so the Android Auto
     * browse tree (which has no WebView) can list them. Replaces the whole mirror.
     */
    @PluginMethod
    fun syncUserState(call: PluginCall) {
        val favorites = call.getArray("favorites")?.toList<String>().orEmpty()
        val playlistsJson = call.getArray("playlists")
        val carRecommendations = call.getObject("carRecommendations")
        io(call) {
            try {
                val favoriteRows = favorites.mapIndexed { i, id -> FavoriteEntity(id, i) }
                val playlistRows = mutableListOf<PlaylistEntity>()
                val trackRows = mutableListOf<PlaylistTrackEntity>()
                for (i in 0 until (playlistsJson?.length() ?: 0)) {
                    val obj = playlistsJson!!.getJSONObject(i)
                    val id = obj.optString("id")
                    if (id.isEmpty()) continue
                    playlistRows.add(PlaylistEntity(id, obj.optString("name", "Playlist"), obj.optLong("createdAt", 0L), i))
                    val ids = obj.optJSONArray("trackIds")
                    for (j in 0 until (ids?.length() ?: 0)) {
                        trackRows.add(PlaylistTrackEntity(id, j, ids!!.getString(j)))
                    }
                }
                db.userDao().replaceUserState(favoriteRows, playlistRows, trackRows)
                val prefs = context.getSharedPreferences(
                    "statocyst",
                    android.content.Context.MODE_PRIVATE,
                ).edit()
                    .putBoolean("user_state_seeded", true)
                if (carRecommendations != null) {
                    prefs.putString(CarRecommendations.PREF_KEY, carRecommendations.toString())
                } else {
                    prefs.remove(CarRecommendations.PREF_KEY)
                }
                prefs.apply()
                PlaybackService.onUserStateChanged()
                net.christopherrutherford.statocyst.widget.NowPlayingWidget.refresh(context)
                call.resolve(
                    JSObject()
                        .put("favorites", favoriteRows.size)
                        .put("playlists", playlistRows.size)
                        .put("carMixes", carRecommendations?.optJSONArray("mixes")?.length() ?: 0),
                )
            } catch (error: Exception) {
                call.reject(error.message ?: "syncUserState failed", error)
            }
        }
    }

    @PluginMethod
    fun validateSession(call: PluginCall) {
        val serverId = call.getString("serverId").orEmpty()
        val stored = JellyfinSessions.get(context, serverId)
        val url = call.getString("url")?.takeIf { it.isNotEmpty() } ?: stored?.url ?: ""
        val token = call.getString("token")?.takeIf { it.isNotEmpty() } ?: stored?.token ?: ""
        if (url.isEmpty() || token.isEmpty()) {
            call.reject("url and token required")
            return
        }
        io(call) {
            // Probe a track that lives on this server; another server's item would 404
            // here and wrongly mark a working session as signed out.
            val itemId = call.getString("itemId")
                ?: dao.getAll().filter { it.sourceKind == "jellyfin" }.let { remote ->
                    remote.firstOrNull { serverId.isNotEmpty() && it.serverId == serverId }
                        ?: remote.firstOrNull { it.serverId.isEmpty() }
                }?.let { it.path.ifEmpty { it.id.removePrefix("jf-") } }
            if (itemId == null) {
                call.resolve(JSObject().put("valid", null as Any?))
                return@io
            }

            // A probe that cannot reach the server must never outlive the app's
            // boot: hostname resolution in particular is not covered by the
            // connection timeout, so answer with `null` (unknown) if it stalls.
            val answered = java.util.concurrent.atomic.AtomicBoolean(false)
            val timer = java.util.Timer()
            timer.schedule(
                object : java.util.TimerTask() {
                    override fun run() {
                        if (answered.compareAndSet(false, true)) {
                            call.resolve(JSObject().put("valid", null as Any?).put("itemId", itemId))
                        }
                    }
                },
                PROBE_TIMEOUT_MS,
            )
            val valid = try {
                JellyfinClient.probeStream(url, itemId, token)
            } catch (_: Exception) {
                null
            } finally {
                timer.cancel()
            }
            if (answered.compareAndSet(false, true)) {
                call.resolve(JSObject().put("valid", valid).put("itemId", itemId))
            }
        }
    }

    @PluginMethod
    fun initiateQuickConnect(call: PluginCall) {
        val url = call.getString("url") ?: ""
        if (url.isEmpty()) { call.reject("url required"); return }
        io(call) {
            val init = JellyfinClient.initiateQuickConnect(url)
            call.resolve(JSObject().put("secret", init.secret).put("code", init.code))
        }
    }

    @PluginMethod
    fun pollQuickConnect(call: PluginCall) {
        val url = call.getString("url") ?: ""
        val secret = call.getString("secret") ?: ""
        if (url.isEmpty() || secret.isEmpty()) { call.reject("url and secret required"); return }
        io(call) {
            call.resolve(JSObject().put("authenticated", JellyfinClient.quickConnectStatus(url, secret)))
        }
    }

    @PluginMethod
    fun loginWithQuickConnect(call: PluginCall) {
        val url = call.getString("url") ?: ""
        val secret = call.getString("secret") ?: ""
        if (url.isEmpty() || secret.isEmpty()) { call.reject("url and secret required"); return }
        io(call) {
            val auth = JellyfinClient.authenticateWithQuickConnect(url, secret)
            call.resolve(authJson(auth))
        }
    }

    // ---------------------------------------------------------- diagnostics

    @PluginMethod
    fun appInfo(call: PluginCall) {
        io(call) {
            val pkg = context.packageManager.getPackageInfo(context.packageName, 0)
            call.resolve(
                JSObject()
                    .put("name", "Statocyst")
                    .put("version", pkg.versionName ?: "0.1.0")
                    .put("versionCode", if (android.os.Build.VERSION.SDK_INT >= 28) pkg.longVersionCode else pkg.versionCode.toLong())
                    .put("platform", "android")
                    .put("carSetup", activity is net.christopherrutherford.statocyst.AutomotiveSetupActivity)
                    .put("android", android.os.Build.VERSION.RELEASE)
                    .put("device", "${android.os.Build.MANUFACTURER} ${android.os.Build.MODEL}")
                    .put("dataPath", context.filesDir.absolutePath),
            )
        }
    }

    @PluginMethod
    fun diagnostics(call: PluginCall) {
        val budget = call.getLong("budgetBytes") ?: DEFAULT_CACHE_BUDGET
        io(call) {
            val snapshot = Diagnostics.snapshot(context, db, cache, budget, queueEntries = PlaybackService.queueEntryCount)
            call.resolve(
                JSObject()
                    .put("databasePath", snapshot.databasePath)
                    .put("logPath", snapshot.logPath)
                    .put("databaseBytes", snapshot.databaseBytes)
                    .put("cacheBytes", snapshot.cacheBytes)
                    .put("schemaVersion", snapshot.schemaVersion)
                    .put("integrity", snapshot.integrity)
                    .put("queueEntries", snapshot.queueEntries)
                    .put("trackCount", snapshot.trackCount),
            )
        }
    }

    @PluginMethod
    fun networkOnline(call: PluginCall) {
        call.resolve(JSObject().put("online", DownloadCenter.isOnline(context)))
    }

    @PluginMethod
    fun healthChecks(call: PluginCall) {
        val budget = call.getLong("budgetBytes") ?: DEFAULT_CACHE_BUDGET
        io(call) {
            val checks = Diagnostics.health(context, db, cache, downloads, budget)
            val array = JSArray(
                checks.map { check ->
                    JSObject()
                        .put("id", check.id)
                        .put("label", check.label)
                        .put("status", check.status)
                        .put("detail", check.detail)
                },
            )
            call.resolve(JSObject().put("checks", array))
        }
    }

    @PluginMethod
    fun exportSupportBundle(call: PluginCall) {
        val budget = call.getLong("budgetBytes") ?: DEFAULT_CACHE_BUDGET
        io(call) {
            try {
                val file = SupportBundle(context, db, downloads, cache).write(budget)
                shareSupportBundle(file)
                call.resolve(JSObject().put("path", file.absolutePath).put("bytes", file.length()))
            } catch (error: Exception) {
                call.reject(error.message ?: "Could not write support bundle", error)
            }
        }
    }

    /**
     * Hands the bundle to the Android share sheet so it is actually reachable
     * from the device. A failed share must not fail the export itself.
     */
    private fun shareSupportBundle(file: File) {
        try {
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
            val send = Intent(Intent.ACTION_SEND).apply {
                type = "application/json"
                putExtra(Intent.EXTRA_STREAM, uri)
                putExtra(Intent.EXTRA_SUBJECT, "Statocyst support bundle")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            activity?.runOnUiThread {
                activity?.startActivity(Intent.createChooser(send, "Share support bundle"))
            }
        } catch (error: Exception) {
            android.util.Log.w("StatocystPlugin", "support bundle share failed", error)
        }
    }

    // --------------------------------------------------------------- helpers

    private val DEFAULT_CACHE_BUDGET = 2L * 1024 * 1024 * 1024

    /** Upper bound for the optional session probe; boot must never wait on it. */
    private val PROBE_TIMEOUT_MS = 4_000L

    private fun podcastAllowLocal(): Boolean =
        context.getSharedPreferences("statocyst", android.content.Context.MODE_PRIVATE)
            .getBoolean("podcast_allow_local", false)

    private fun rememberPodcastAllowLocal(value: Boolean) {
        context.getSharedPreferences("statocyst", android.content.Context.MODE_PRIVATE)
            .edit().putBoolean("podcast_allow_local", value).apply()
    }

    // Bounded pools owned by the plugin: native calls no longer spawn a thread each, and
    // long-running prefetches cannot starve the call pool.
    private val ioPool: java.util.concurrent.ExecutorService = java.util.concurrent.Executors.newFixedThreadPool(4) { r ->
        Thread(r, "statocyst-io").apply { isDaemon = true }
    }
    private val prefetchPool: java.util.concurrent.ExecutorService = java.util.concurrent.Executors.newFixedThreadPool(2) { r ->
        Thread(r, "statocyst-prefetch").apply { isDaemon = true }
    }

    private fun background(block: () -> Unit) {
        try {
            prefetchPool.execute {
                try {
                    block()
                } catch (error: Exception) {
                    android.util.Log.w("StatocystPlugin", "background task failed", error)
                }
            }
        } catch (error: java.util.concurrent.RejectedExecutionException) {
            android.util.Log.w("StatocystPlugin", "background task dropped (plugin destroyed)", error)
        }
    }

    private fun io(call: PluginCall? = null, block: suspend () -> Unit) {
        try {
            ioPool.execute {
                try {
                    runBlocking { block() }
                } catch (error: Exception) {
                    // A failing call must never crash the WebView thread, but it must
                    // also not leave the JS promise pending forever. Without a call it
                    // still logs.
                    android.util.Log.w("StatocystPlugin", "call failed", error)
                    call?.reject(error.message ?: "Native call failed")
                }
            }
        } catch (error: java.util.concurrent.RejectedExecutionException) {
            android.util.Log.w("StatocystPlugin", "call dropped (plugin destroyed)", error)
            call?.reject("Native layer is shutting down")
        }
    }

    private fun emit(event: String, payload: JSObject) {
        activity?.runOnUiThread { notifyListeners(event, payload) }
    }

    private fun notifyCacheChanged() {
        emit("cacheChanged", JSObject())
    }

    private fun trackJson(
        t: MediaItemEntity,
        lastPlayedAt: String? = null,
        playCount: Int = 0,
    ): JSObject = JSObject()
        .put("id", t.id)
        .put("title", t.title)
        .put("artist", t.artist)
        .put("album", t.album)
        .put("albumArtist", t.albumArtist)
        .put("durationMs", t.durationMs)
        .put("sourceKind", t.sourceKind)
        .put("sourceLabel", t.sourceLabel)
        .put("sourceId", t.sourceId)
        .put("jellyfinServerId", if (t.sourceKind.startsWith("jellyfin") && t.serverId.isNotEmpty()) t.serverId else null)
        .put("jellyfinItemId", if (t.sourceKind.startsWith("jellyfin")) t.path.ifEmpty { t.id.removePrefix("jf-") } else null)
        .put("trackNo", t.trackNo)
        .put("year", t.year)
        .put("genre", t.genre)
        .put("format", t.format)
        .put("sizeBytes", t.sizeBytes)
        .put("bitrate", t.bitrate)
        .put("jellyfinImageTag", t.jellyfinImageTag)
        .put("albumId", t.albumId)
        .put("mediaKind", t.mediaKind)
        .put("mediaForm", t.mediaForm)
        .put("artworkUrl", versionedArtwork(artworkFor(t)))
        .put("artistArtworkUrl", versionedArtwork(artistArtworkFor(t)))
        .put("missing", t.missing)
        .put("lastPlayedAt", lastPlayedAt)
        .put("playCount", playCount)

    /**
     * Loopback artwork URL. Opt-in MusicBrainz artwork overrides the server's; a Jellyfin track
     * falls back to its own image (the server adds the session header) when nothing is found online.
     */
    private fun artworkFor(t: MediaItemEntity): String? {
        if (t.sourceKind == "podcast") {
            return t.artworkPath?.let { LocalMediaServer.localUri(context, File(it)) }
        }
        val artist = t.albumArtist ?: t.artist
        if (!t.sourceKind.startsWith("jellyfin")) {
            return LocalMediaServer.extArtUri(context, artist, t.album, null, null, t.artworkPath)
                ?: t.artworkPath?.let { LocalMediaServer.localUri(context, File(it)) }
        }
        val itemId = t.albumId?.takeIf { it.isNotEmpty() } ?: t.path.ifEmpty { t.id.removePrefix("jf-") }
        val tag = t.jellyfinImageTag.orEmpty().takeIf { !t.albumId.isNullOrEmpty() } ?: ""
        return LocalMediaServer.extArtUri(context, artist, t.album, itemId, tag)
            ?: LocalMediaServer.artUri(context, itemId, tag)
    }

    /** Opt-in MusicBrainz artist photo for tracks with no Jellyfin artwork of their own; null otherwise. */
    private fun artistArtworkFor(t: MediaItemEntity): String? =
        if (t.sourceKind.startsWith("jellyfin")) null
        else LocalMediaServer.extArtUri(context, t.albumArtist ?: t.artist, null)

    private fun artworkGeneration(): Int =
        context.getSharedPreferences("statocyst", android.content.Context.MODE_PRIVATE)
            .getInt("artwork_generation", 0)

    /** Adds the reanalysis generation so the WebView reloads covers after a cache clear. */
    private fun versionedArtwork(url: String?): String? {
        if (url == null) return null
        val generation = artworkGeneration()
        if (generation <= 0) return url
        return if (url.contains('?')) "$url&v=$generation" else "$url?v=$generation"
    }

    @PluginMethod
    fun reanalyzeArtwork(call: PluginCall) {
        io(call) {
            val cleared = JellyfinArtwork.clearCache(context)
            val prefs = context.getSharedPreferences("statocyst", android.content.Context.MODE_PRIVATE)
            val generation = (prefs.getInt("artwork_generation", 0) + 1)
            prefs.edit().putInt("artwork_generation", generation).apply()
            call.resolve(JSObject().put("cleared", cleared).put("generation", generation))
        }
    }

    @PluginMethod
    fun getExternalArtwork(call: PluginCall) {
        call.resolve(JSObject().put("enabled", ExternalArt.enabled(context)))
    }

    /** Turns opt-in MusicBrainz artwork on or off and refreshes the Android Auto browse tree. */
    @PluginMethod
    fun setExternalArtwork(call: PluginCall) {
        val enabled = call.getBoolean("enabled") ?: false
        ExternalArt.setEnabled(context, enabled)
        PlaybackService.onCatalogChanged()
        call.resolve(JSObject().put("enabled", enabled))
    }

    private fun downloadJson(d: DownloadEntity, mediaForm: String?): JSObject = JSObject()
        .put("trackId", d.trackId)
        .put("localPath", d.localPath)
        .put("sizeBytes", d.sizeBytes)
        .put("sha256", d.sha256)
        .put("container", d.container)
        .put("verified", d.verified)
        .put("createdAt", d.createdAt)
        .put("profile", d.profile)
        .put("variant", d.profile)
        .put("mediaForm", mediaForm ?: "audio")
        .put("codec", d.codec)
        .put("bitRate", d.bitRate)
        .put("sourceBytes", d.sourceBytes)

    private fun downloadSummary(d: DownloadEntity): JSObject = JSObject()
        .put("trackId", d.trackId)
        .put("sizeBytes", d.sizeBytes)
        .put("sha256", d.sha256)
        .put("verified", d.verified)

    private fun authJson(auth: net.christopherrutherford.statocyst.jellyfin.JellyfinAuthResult): JSObject = JSObject()
        .put("serverId", auth.serverId)
        .put("userId", auth.userId)
        .put("userName", auth.userName)
        .put("accessToken", auth.accessToken)

    private fun emptyImport(cancelled: Boolean): JSObject = JSObject()
        .put("sourceId", null as Any?)
        .put("sourceLabel", null as Any?)
        .put("imported", 0)
        .put("duplicates", 0)
        .put("missing", 0)
        .put("rejected", JSArray())
        .put("tracks", JSArray())
        .put("cancelled", cancelled)

    /**
     * Jellyfin item ids come from the file path, so two servers that index the same
     * path (or a cloned server) hand out identical ids. The first server keeps the
     * plain `jf-<id>` row; a second server's copy gets its own server-scoped id so
     * it adds a track instead of overwriting the first server's.
     */
    private suspend fun scopedToServer(entity: MediaItemEntity): MediaItemEntity {
        val itemId = entity.path
        val tag = Integer.toHexString(entity.serverId.hashCode())
        val scoped = entity.copy(id = "jf-$tag-$itemId", pathKey = "jellyfin:$tag:$itemId")
        val plain = dao.getById(entity.id)
        val ownedByOther = plain != null && plain.serverId.isNotEmpty() && plain.serverId != entity.serverId
        return if (ownedByOther || dao.getById(scoped.id) != null) scoped else entity
    }

    private fun jellyfinEntity(
        item: org.json.JSONObject,
        serverId: String,
        serverName: String,
        albumArt: JellyfinAlbumArt = JellyfinAlbumArt(emptyList()),
    ): MediaItemEntity {
        val art = albumArt.resolve(item)
        val artists = item.optJSONArray("Artists")
        val albumArtist = JellyfinAlbumArt.clean(item.optString("AlbumArtist"))
        val artist = (0 until (artists?.length() ?: 0)).firstNotNullOfOrNull { JellyfinAlbumArt.clean(artists?.optString(it)) }
            ?: albumArtist ?: "Unknown artist"
        val source = item.optJSONArray("MediaSources")?.optJSONObject(0)
        val now = java.time.Instant.now().toString()
        return MediaItemEntity(
            id = "jf-" + item.optString("Id"),
            sourceId = "jellyfin",
            path = item.optString("Id"),
            pathKey = "jellyfin:" + item.optString("Id"),
            fileName = item.optString("Name"),
            ext = source?.optString("Container") ?: "audio",
            sizeBytes = source?.optLong("Size") ?: 0,
            mtimeMs = 0,
            title = item.optString("Name"),
            artist = artist,
            album = JellyfinAlbumArt.clean(item.optString("Album")) ?: "Unknown album",
            albumArtist = albumArtist ?: artist,
            trackNo = if (item.has("IndexNumber")) item.getInt("IndexNumber") else null,
            discNo = if (item.has("ParentIndexNumber")) item.getInt("ParentIndexNumber") else null,
            year = if (item.has("ProductionYear")) item.getInt("ProductionYear") else null,
            genre = item.optJSONArray("Genres")?.let { g ->
                (0 until g.length()).map { g.getString(it) }.joinToString(", ")
            },
            durationMs = (item.optLong("RunTimeTicks", 0) / 10000).toLong(),
            bitrate = source?.optInt("Bitrate", 0)?.takeIf { it > 0 },
            sampleRate = null,
            channels = null,
            codec = source?.optString("Codec"),
            format = source?.optString("Container"),
            artworkPath = null,
            jellyfinImageTag = art.tag,
            albumId = art.itemId.takeIf { it.isNotEmpty() },
            sourceKind = "jellyfin",
            sourceLabel = serverName,
            addedAt = now,
            updatedAt = now,
            serverId = serverId,
        )
    }
}
