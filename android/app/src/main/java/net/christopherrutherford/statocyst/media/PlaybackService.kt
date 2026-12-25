package net.christopherrutherford.statocyst.media

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.Timeline
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import androidx.media3.datasource.DataSourceBitmapLoader
import androidx.media3.datasource.HttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.upstream.DefaultBandwidthMeter
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.source.ShuffleOrder.DefaultShuffleOrder
import net.christopherrutherford.statocyst.library.Duplicates
import net.christopherrutherford.statocyst.jellyfin.JellyfinAuth
import net.christopherrutherford.statocyst.jellyfin.JellyfinSessions
import net.christopherrutherford.statocyst.radio.RadioBuilder
import net.christopherrutherford.statocyst.radio.RadioScorer
import net.christopherrutherford.statocyst.widget.NowPlayingWidget
import net.christopherrutherford.statocyst.widget.WidgetState
import net.christopherrutherford.statocyst.widget.WidgetStateStore
import androidx.media3.session.DefaultMediaNotificationProvider
import androidx.media3.session.LibraryResult
import androidx.media3.session.MediaLibraryService
import androidx.media3.session.CommandButton
import androidx.media3.session.MediaConstants
import androidx.media3.session.MediaSession
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionError
import androidx.media3.session.SessionResult
import com.google.common.collect.ImmutableList as GuavaList
import com.google.common.collect.ImmutableList
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.SettableFuture
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.CancellationException
import net.christopherrutherford.statocyst.R
import net.christopherrutherford.statocyst.db.MediaItemEntity
import net.christopherrutherford.statocyst.db.StatocystDatabase
import java.io.File

/**
 * The single owner of audio on Android. The ExoPlayer here holds the real queue
 * (including shuffle/repeat), and is driven by the WebView (through a
 * MediaController), the notification, hardware buttons and Android Auto alike,
 * so every surface sees the same state. Serves the Auto browse tree from the
 * local Room catalog with no WebView involvement.
 */
class PlaybackService : MediaLibraryService() {

    private val database by lazy { StatocystDatabase.getInstance(this) }
    private val dao by lazy { database.mediaItemDao() }
    private val podcastDao by lazy { database.podcastDao() }
    private val resolver by lazy { SourceResolver(this) }
    private val userDao by lazy { database.userDao() }
    private val queueStore by lazy { QueueStore(this) }
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var contextTail: ContextTail? = null
    private var positionTicker: kotlinx.coroutines.Job? = null
    /** Last podcast track id marked as started, so a rebuild does not inflate play counts. */
    private var lastPodcastStartedTrackId: String? = null
    /** Last resume position written per episode, to avoid a database write every tick. */
    private val podcastResumeWrites = mutableMapOf<String, Long>()

    private val player: ExoPlayer by lazy {
        val bandwidthMeter = DefaultBandwidthMeter.Builder(this).build()
        AdaptiveQuality.bandwidth = bandwidthMeter
        ExoPlayer.Builder(this)
            .setBandwidthMeter(bandwidthMeter)
            .setMediaSourceFactory(DefaultMediaSourceFactory(JellyfinAuth.dataSourceFactory(this)))
            // Audio is small, so hold minutes of it rather than the default fifty seconds:
            // a tunnel or a dead spot then passes without the music stopping.
            .setLoadControl(
                DefaultLoadControl.Builder()
                    .setBufferDurationsMs(60_000, 180_000, 2_000, 5_000)
                    .setTargetBufferBytes(48 * 1024 * 1024)
                    .build(),
            )
            .build().apply {
            setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(C.USAGE_MEDIA)
                    .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
                    .build(),
                true,
            )
            setHandleAudioBecomingNoisy(true)
            // Hold a wake lock only while the service is actually playing.
            // The old activity-level partial lock kept the CPU awake (and the
            // WebView rendering) even when no audio was playing.
            setWakeMode(C.WAKE_MODE_NETWORK)
            setWakeMode(C.WAKE_MODE_NETWORK)
            addListener(object : Player.Listener {
                override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
                    // A finished podcast episode is complete before the next one starts.
                    if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO) {
                        val finished = lastPodcastStartedTrackId
                        if (finished != null && finished != mediaItem?.let(QueueItems::trackIdOf)) {
                            markPodcastCompleted(finished)
                        }
                    }
                    // A swap of the item itself (below) must not trigger another look at it.
                    if (reason != Player.MEDIA_ITEM_TRANSITION_REASON_PLAYLIST_CHANGED) {
                        networkHold = false
                        recovery?.cancel()
                        recovery = null
                        refreshItem(currentMediaItemIndex)
                    }
                    publishWidget()
                    persistQueue()
                    extendContext()
                    prefetchCurrent(mediaItem)
                    refreshButtons()
                    maybeMarkPodcastStarted()
                }
                override fun onTimelineChanged(timeline: Timeline, reason: Int) {
                    queueEntryCount = player.mediaItemCount
                    if (applyPendingShuffle()) return
                    persistQueue()
                    notifyBrowseChanged(BrowseIds.QUEUE)
                }
                override fun onShuffleModeEnabledChanged(shuffleModeEnabled: Boolean) {
                    persistQueue()
                    refreshButtons()
                }
                override fun onRepeatModeChanged(repeatMode: Int) {
                    persistQueue()
                    refreshButtons()
                }
                override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
                    if (playWhenReady && player.playbackState == Player.STATE_BUFFERING) watchForStall()
                    // A deliberate pause cancels a network hold; it must not restart under the user.
                    if (!playWhenReady) {
                        networkHold = false
                        recovery?.cancel()
                        recovery = null
                    }
                    publishWidget()
                }
                override fun onPlaybackStateChanged(playbackState: Int) {
                    if (playbackState == Player.STATE_READY) endRecovery()
                    if (playbackState == Player.STATE_BUFFERING && playWhenReady) watchForStall() else stallWatch?.cancel()
                    publishWidget()
                }
                override fun onEvents(player: Player, events: Player.Events) {
                    if (!events.contains(Player.EVENT_PLAYBACK_STATE_CHANGED) || player.playbackState != Player.STATE_ENDED) return
                    val index = player.currentMediaItemIndex
                    val count = player.mediaItemCount
                    val next = QueueContinuity.nextAfterEnd(
                        index, count, player.playWhenReady, player.shuffleModeEnabled, player.repeatMode,
                    )
                    val recover = next != null && player.playerError == null
                    lastQueueEnd = QueueEnd(
                        index, count, player.nextMediaItemIndex, player.playWhenReady,
                        player.shuffleModeEnabled, player.repeatMode, recover,
                    )
                    android.util.Log.i(TAG, "ended $lastQueueEnd")
                    if (next != null && recover) player.seekToDefaultPosition(next)
                }
                override fun onMediaMetadataChanged(mediaMetadata: MediaMetadata) = publishWidget()
                override fun onIsPlayingChanged(isPlaying: Boolean) {
                    if (isPlaying) {
                        consecutiveErrors = 0
                        vanishedTried.clear()
                        maybeMarkPodcastStarted()
                        // Only an actual audible start is listening history; building or
                        // restoring a queue is not.
                        recordRecent(player.currentMediaItem)
                        startPositionTicker()
                    } else {
                        positionTicker?.cancel()
                        persistQueue()
                        scope.launch { persistPodcastProgress(force = true) }
                    }
                }
                override fun onPositionDiscontinuity(
                    oldPosition: Player.PositionInfo,
                    newPosition: Player.PositionInfo,
                    reason: Int,
                ) {
                    // The server cannot seek inside a transcode, so a seek into one plays the original instead.
                    if (reason == Player.DISCONTINUITY_REASON_SEEK && newPosition.positionMs > TRANSCODE_START_MS &&
                        JellyfinAuth.isTranscodeUrl(currentMediaItem?.localConfiguration?.uri?.toString())
                    ) {
                        refreshItem(currentMediaItemIndex, AdaptiveQuality.Mode.DIRECT, resumeAtMs = newPosition.positionMs)
                    }
                    if (reason == Player.DISCONTINUITY_REASON_SEEK ||
                        reason == Player.DISCONTINUITY_REASON_AUTO_TRANSITION
                    ) {
                        persistQueue()
                        scope.launch { persistPodcastProgress(force = true) }
                    }
                }
                override fun onPlayerError(error: PlaybackException) {
                    android.util.Log.w(TAG, "player error: ${error.errorCodeName}", error)
                    val http = (error.cause as? HttpDataSource.InvalidResponseCodeException)?.responseCode
                    val item = currentMediaItem
                    val jellyfin = item?.mediaMetadata?.extras?.getBoolean(EXTRA_JELLYFIN_STREAM) == true
                    val missing = http == 404 && jellyfin &&
                        JellyfinSessions.forUri(this@PlaybackService, item?.localConfiguration?.uri?.toString()) == null
                    if (PlaybackFailures.requiresSignIn(http, jellyfin, missing)) {
                        pause()
                        reportSignInNeeded()
                        return
                    }
                    if (PlaybackFailures.isNetworkLoss(error.errorCode, http)) {
                        recoverFromNetworkLoss(error)
                        return
                    }
                    // A copy on the device that is gone (evicted, or the cache was cleared) is streamed
                    // again, once, rather than treated as an unplayable song.
                    if (http == 404 && item != null && !isRemote(item) && vanishedTried.add(item.mediaId)) {
                        reloadFromSource(item)
                        return
                    }
                    skipFailedItem(error)
                }
            })
        }
    }

    private var consecutiveErrors = 0
    private val vanishedTried = mutableSetOf<String>()

    /** Skip an unplayable item (offline, expired token) instead of stalling, but stop once every remaining item has failed in a row. */
    private fun skipFailedItem(error: PlaybackException) {
        reportFailure(error)
        if (++consecutiveErrors <= player.mediaItemCount && player.hasNextMediaItem()) {
            player.seekToNextMediaItem()
            player.prepare()
        }
    }

    private fun reloadFromSource(item: MediaItem) {
        scope.launch {
            val index = player.currentMediaItemIndex
            val position = player.currentPosition
            val fresh = resolveItem(item)
            val moved = player.currentMediaItem?.mediaId != item.mediaId
            if (fresh == null || moved || fresh.localConfiguration?.uri == item.localConfiguration?.uri) {
                if (!moved) skipFailedItem(PlaybackException("file gone", null, PlaybackException.ERROR_CODE_IO_FILE_NOT_FOUND))
                return@launch
            }
            replaceKeepingOrder(index, fresh.buildUpon().setMediaId(item.mediaId).build())
            player.seekTo(index, position)
            player.prepare()
        }
    }

    /**
     * Swaps the item at [index] for [item] (a new source for the same queue slot) without
     * disturbing the play order. A new URI cannot be updated in place, so ExoPlayer adds the
     * new item and removes the old one, and the default shuffle order puts the added item at a
     * random point in the play order. Done on every song change and prefetch, that left songs
     * behind the one playing, and shuffle play reported "Queue ended" a few songs in with the
     * rest of the queue unplayed. The swap keeps every index, so the saved order still fits.
     */
    private fun replaceKeepingOrder(index: Int, item: MediaItem) {
        val order = currentShuffleOrder()
        player.replaceMediaItem(index, item)
        if (ShuffleOrders.isPermutation(order, player.mediaItemCount)) {
            player.setShuffleOrder(DefaultShuffleOrder(order.toIntArray(), System.nanoTime()))
        }
    }

    private var stallWatch: Job? = null

    /**
     * A song that is still buffering after a few seconds is on a connection too slow for the
     * original. In Adaptive mode, and while it is still near its start, it is restarted as a
     * transcode instead.
     */
    private fun watchForStall() {
        stallWatch?.cancel()
        stallWatch = scope.launch {
            delay(STALL_MS)
            if (player.playbackState != Player.STATE_BUFFERING || !isOnline() || !AdaptiveQuality.isAuto(this@PlaybackService)) return@launch
            if (player.currentPosition > TRANSCODE_START_MS) return@launch
            refreshItem(player.currentMediaItemIndex, stalled = true)
        }
    }

    /**
     * Looks again at how the queue entry at [index] should be played: a copy that has since reached
     * the device replaces its stream, and a connection that has since changed can change the
     * quality. A transcode is only taken at the start of a song, as it cannot be joined later.
     */
    private fun refreshItem(
        index: Int,
        mode: AdaptiveQuality.Mode? = null,
        stalled: Boolean = false,
        resumeAtMs: Long? = null,
    ) {
        if (index < 0 || index >= player.mediaItemCount) return
        val old = player.getMediaItemAt(index)
        if (!isRemote(old)) return
        scope.launch {
            try {
                val fresh = resolveItem(old, mode, stalled) ?: return@launch
                if (index >= player.mediaItemCount) return@launch
                val now = player.getMediaItemAt(index)
                if (now.mediaId != old.mediaId) return@launch
                val newUri = fresh.localConfiguration?.uri?.toString()
                if (newUri == now.localConfiguration?.uri?.toString()) return@launch
                val isCurrent = index == player.currentMediaItemIndex
                val position = resumeAtMs ?: player.currentPosition
                if (isCurrent && JellyfinAuth.isTranscodeUrl(newUri) && position > TRANSCODE_START_MS) return@launch
                replaceKeepingOrder(index, fresh.buildUpon().setMediaId(old.mediaId).build())
                if (isCurrent) player.seekTo(index, position)
            } catch (e: Exception) {
                android.util.Log.w(TAG, "refreshItem failed", e)
            }
        }
    }

    private val networkSignal = Channel<Unit>(Channel.CONFLATED)
    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    private var recovery: Job? = null
    private var recoveryAttempts = 0

    /** Wakes a waiting recovery the moment a network appears instead of sleeping out the backoff. */
    private fun watchNetwork() {
        val cm = getSystemService(ConnectivityManager::class.java) ?: return
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                networkSignal.trySend(Unit)
            }
        }
        if (runCatching { cm.registerDefaultNetworkCallback(callback) }.isSuccess) networkCallback = callback
    }

    private fun endRecovery() {
        recovery?.cancel()
        recovery = null
        recoveryAttempts = 0
        networkHold = false
    }

    /**
     * The stream died because the connection or the server did. Hold the song at its
     * position and keep trying: a server that just failed is skipped so a duplicate
     * on another server takes over, a finished cache copy is used, and a returning
     * network resumes playback where it stopped.
     *
     * This deliberately has no attempt limit. Rural dead zones can last minutes or
     * hours; giving up after two and a half minutes left the user to press play.
     * The loop sleeps between attempts and wakes immediately on a network callback.
     */
    private fun recoverFromNetworkLoss(error: PlaybackException) {
        if (recovery?.isActive == true) return
        recovery = scope.launch {
            networkHold = true
            var attempt = 0
            while (isActive) {
                if (!isOnline()) {
                    networkHold = true
                    // Wake on the next available network, or re-check every 30 s.
                    withTimeoutOrNull(NETWORK_POLL_MS) { networkSignal.receive() }
                    continue
                }
                val current = player.currentMediaItem ?: return@launch
                val index = player.currentMediaItemIndex
                val position = player.currentPosition
                current.localConfiguration?.uri?.toString()
                    ?.let { JellyfinSessions.forUri(this@PlaybackService, it) }
                    ?.let { StreamFailover.markFailed(it.serverId) }
                // A transcode cannot be joined part-way through; the original can.
                val mode = if (position > TRANSCODE_START_MS) AdaptiveQuality.Mode.DIRECT else null
                val fresh = resolveItem(current, mode)
                if (fresh == null) {
                    delay(backoff(attempt++))
                    continue
                }
                replaceKeepingOrder(index, fresh.buildUpon().setMediaId(current.mediaId).build())
                player.seekTo(index, position)
                player.prepare()
                // Give the new source time to buffer before judging it failed.
                var waited = 0
                while (waited < 15_000 && player.playerError == null && player.playbackState != Player.STATE_READY) {
                    delay(500)
                    waited += 500
                }
                if (player.playbackState == Player.STATE_READY) {
                    networkHold = false
                    return@launch
                }
                networkHold = true
                delay(backoff(attempt++))
            }
        }
    }

    /** Backoff grows to 30 s and is jittered so two devices do not retry in lockstep. */
    private fun backoff(attempt: Int): Long {
        val steps = PlaybackFailures.RECOVERY_BACKOFF_MS
        val base = steps[attempt.coerceIn(0, steps.lastIndex)]
        val jitter = (base * 0.2 * kotlin.random.Random.nextDouble()).toLong()
        return base + jitter
    }

    /** Tells the car and notification why a song failed instead of just skipping it. */
    private suspend fun missingSession(trackId: String): Boolean {
        val track = dao.getById(trackId) ?: return false
        if (!track.sourceKind.startsWith("jellyfin") || JellyfinSessions.forTrack(this, track) != null) return false
        reportSignInNeeded()
        return true
    }

    private fun reportSignInNeeded() {
        val failure = PlaybackFailures.describe(PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS, 401)
        if (::librarySession.isInitialized) librarySession.sendError(SessionError(failure.sessionCode, failure.message))
    }

    private fun reportFailure(error: PlaybackException) {
        val http = (error.cause as? HttpDataSource.InvalidResponseCodeException)?.responseCode
        val failure = PlaybackFailures.describe(error.errorCode, http)
        if (::librarySession.isInitialized) {
            librarySession.sendError(SessionError(failure.sessionCode, failure.message))
        }
    }

    private lateinit var librarySession: MediaLibraryService.MediaLibrarySession

    @Volatile
    private var cachedTracks: List<MediaItemEntity>? = null
    private var cachedAliases: Map<String, String> = emptyMap()

    override fun onCreate() {
        super.onCreate()
        instance = this
        watchNetwork()
        // Create notification channel
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = android.app.NotificationChannel(
                CHANNEL_ID,
                getString(R.string.app_name),
                android.app.NotificationManager.IMPORTANCE_LOW,
            )
            val nm = getSystemService(android.content.Context.NOTIFICATION_SERVICE) as android.app.NotificationManager
            nm.createNotificationChannel(channel)
        }
        val launchIntent = packageManager.getLaunchIntentForPackage(packageName)
            ?: Intent(this, Class.forName("net.christopherrutherford.statocyst.MainActivity"))
        val sessionActivity = PendingIntent.getActivity(
            this,
            0,
            launchIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        librarySession = MediaLibraryService.MediaLibrarySession.Builder(
            this,
            NavigationPlayer(player),
            LibrarySessionCallback(),
        )
            .setSessionActivity(sessionActivity)
            .setBitmapLoader(
                DataSourceBitmapLoader(
                    DataSourceBitmapLoader.DEFAULT_EXECUTOR_SERVICE.get(),
                    JellyfinAuth.dataSourceFactory(this),
                ),
            )
            .build()
        // Media3 owns the (single) media notification and the foreground state:
        // it promotes the service when playback starts and demotes it on pause.
        try {
            val notificationProvider = DefaultMediaNotificationProvider.Builder(this)
                .setChannelId(CHANNEL_ID)
                .setChannelName(R.string.app_name)
                .build()
            setMediaNotificationProvider(notificationProvider)
        } catch (e: Exception) {
            android.util.Log.w(TAG, "notification provider setup failed", e)
        }
        loadFavorites()
        restoreQueue()
    }

    override fun onGetSession(
        controllerInfo: MediaSession.ControllerInfo,
    ): MediaLibraryService.MediaLibrarySession = librarySession

    override fun onDestroy() {
        try {
            persistQueue()
            publishWidget(playing = false)
        } catch (e: Exception) {
            android.util.Log.w(TAG, "final persist failed", e)
        }
        if (instance === this) {
            instance = null
            queueEntryCount = 0
        }
        networkCallback?.let { runCatching { getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(it) } }
        scope.cancel()
        librarySession.release()
        player.release()
        super.onDestroy()
    }

    @Volatile
    private var favoriteIds: Set<String> = emptySet()

    private fun currentTrackId(): String? =
        if (player.mediaItemCount == 0) null else player.currentMediaItem?.let(QueueItems::trackIdOf)

    /** Shuffle / repeat / favorite as head-unit buttons; icons reflect the live state. */
    private fun buttons(): GuavaList<CommandButton> {
        val shuffle = CommandButton.Builder(
            if (player.shuffleModeEnabled) CommandButton.ICON_SHUFFLE_ON else CommandButton.ICON_SHUFFLE_OFF,
        )
            .setDisplayName(getString(R.string.auto_shuffle))
            .setSessionCommand(SessionCommand(CMD_SHUFFLE, android.os.Bundle.EMPTY))
            .build()
        val repeat = CommandButton.Builder(
            when (player.repeatMode) {
                Player.REPEAT_MODE_ALL -> CommandButton.ICON_REPEAT_ALL
                Player.REPEAT_MODE_ONE -> CommandButton.ICON_REPEAT_ONE
                else -> CommandButton.ICON_REPEAT_OFF
            },
        )
            .setDisplayName(getString(R.string.auto_repeat))
            .setSessionCommand(SessionCommand(CMD_REPEAT, android.os.Bundle.EMPTY))
            .build()
        val favorite = currentTrackId()?.let { it in favoriteIds } ?: false
        val heart = CommandButton.Builder(
            if (favorite) CommandButton.ICON_HEART_FILLED else CommandButton.ICON_HEART_UNFILLED,
        )
            .setDisplayName(getString(R.string.auto_favorite))
            .setSessionCommand(SessionCommand(CMD_FAVORITE, android.os.Bundle.EMPTY))
            .build()
        return GuavaList.of(shuffle, repeat, heart)
    }

    /** Mirrors the current song into the home-screen widget. */
    private fun publishWidget(playing: Boolean = isActivelyPlaying()) {
        try {
            val item = if (player.mediaItemCount == 0) null else player.currentMediaItem
            val meta = item?.mediaMetadata
            WidgetStateStore(this).save(
                WidgetState(
                    trackId = item?.let(QueueItems::trackIdOf),
                    title = meta?.title?.toString(),
                    artist = meta?.artist?.toString(),
                    artworkUri = meta?.artworkUri?.toString(),
                    playing = playing && item != null,
                ),
            )
            NowPlayingWidget.refresh(this)
        } catch (e: Exception) {
            android.util.Log.w(TAG, "publishWidget failed", e)
        }
    }

    private fun isActivelyPlaying(): Boolean =
        player.playWhenReady && (player.playbackState == Player.STATE_READY || player.playbackState == Player.STATE_BUFFERING)

    private fun refreshButtons() {
        if (!::librarySession.isInitialized) return
        librarySession.setMediaButtonPreferences(buttons())
    }

    private fun loadFavorites() {
        scope.launch {
            try {
                favoriteIds = withContext(Dispatchers.IO) { userDao.favorites().map { it.trackId }.toSet() }
                refreshButtons()
                NowPlayingWidget.refresh(this@PlaybackService)
            } catch (e: Exception) {
                android.util.Log.w(TAG, "loadFavorites failed", e)
            }
        }
    }

    private fun toggleCurrentFavorite() {
        val trackId = currentTrackId() ?: return
        scope.launch {
            try {
                withContext(Dispatchers.IO) { userDao.toggleFavorite(trackId) }
                val all = withContext(Dispatchers.IO) { userDao.favorites().map { it.trackId } }
                favoriteIds = all.toSet()
                refreshButtons()
                NowPlayingWidget.refresh(this@PlaybackService)
                notifyBrowseChanged(BrowseIds.FAVORITES)
                favoritesListener?.invoke(all)
            } catch (e: Exception) {
                android.util.Log.w(TAG, "toggleFavorite failed", e)
            }
        }
    }

    /** Drops the cached track list so the next browse reads fresh rows. */
    private fun dropCatalogCache() {
        cachedTracks = null
    }

    /** Tells subscribed browsers (Auto) that [folders] changed so they re-fetch them. */
    private fun notifyBrowseChanged(vararg folders: String) {
        if (!::librarySession.isInitialized) return
        for (folder in folders) {
            librarySession.notifyChildrenChanged(folder, Int.MAX_VALUE, null)
        }
        librarySession.notifyChildrenChanged(BrowseIds.ROOT, Int.MAX_VALUE, null)
    }

    private suspend fun tracks(): List<MediaItemEntity> {
        cachedTracks?.let { return it }
        return withContext(Dispatchers.IO) {
            val all = dao.getAll().filter { it.mediaKind == "music" }
            val hidden = Duplicates.hiddenToKeeper(all)
            cachedAliases = hidden
            if (hidden.isEmpty()) all else all.filterNot { it.id in hidden }
        }.also { cachedTracks = it }
    }

    /** A favorite, recent or playlist entry saved against a hidden duplicate shows as the row kept. */
    private fun canonical(ids: List<String>, aliases: Map<String, String>): List<String> =
        if (aliases.isEmpty()) ids else ids.map { aliases[it] ?: it }.distinct()

    private fun isOnline(): Boolean {
        val cm = getSystemService(ConnectivityManager::class.java) ?: return true
        val caps = cm.getNetworkCapabilities(cm.activeNetwork) ?: return false
        return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    }

    /** Catalog + favorites/playlists/recents + the live queue. Must run on the main thread. */
    private suspend fun browseData(): BrowseData {
        val catalog = tracks()
        val aliases = cachedAliases
        val user = withContext(Dispatchers.IO) {
            Triple(userDao.favorites(), userDao.recents(RECENT_LIMIT), Pair(userDao.playlists(), userDao.playlistTracks()))
        }
        val (favorites, recents, playlistRows) = user
        val carSnapshot = withContext(Dispatchers.IO) {
            CarRecommendations.parseSnapshot(
                getSharedPreferences("statocyst", Context.MODE_PRIVATE)
                    .getString(CarRecommendations.PREF_KEY, null),
            )
        }
        val canonicalRecentById = mutableMapOf<String, net.christopherrutherford.statocyst.db.RecentEntity>()
        for (row in recents) {
            val keeper = aliases[row.trackId] ?: row.trackId
            val existing = canonicalRecentById[keeper]
            if (existing == null || row.playedAt > existing.playedAt) {
                canonicalRecentById[keeper] = row.copy(trackId = keeper)
            }
        }
        val recentRows = canonicalRecentById.values.sortedByDescending { it.playedAt }
        val favoriteIds = canonical(
            favorites.sortedByDescending { it.position }.map { it.trackId },
            aliases,
        ).toSet()
        val stale = CarRecommendations.isStale(carSnapshot)
        val fallback = if (carSnapshot.mixes.isEmpty() || stale) {
            withContext(Dispatchers.IO) {
                CarRecommender.build(catalog, favoriteIds, recentRows)
            }
        } else {
            null
        }
        val effectiveMixes = fallback?.mixes ?: carSnapshot.mixes
        val podcastFeeds = withContext(Dispatchers.IO) {
            val mediaById = mutableMapOf<String, MediaItemEntity>()
            podcastDao.listFeeds().map { feed ->
                val episodeIds = podcastDao.listEpisodes(feed.id).mapNotNull { episode ->
                    dao.getById(episode.mediaItemId)?.let { media ->
                        mediaById[media.id] = media
                        media.id
                    }
                }
                PodcastFeedInfo(
                    id = feed.id,
                    title = feed.title,
                    author = feed.author,
                    artworkPath = feed.artworkPath,
                    episodeIds = episodeIds,
                )
            } to mediaById
        }
        val hasRemote = catalog.any { it.sourceKind.startsWith("jellyfin") }
        val signedIn = JellyfinSessions.any(this)
        val notice = when {
            catalog.isEmpty() && podcastFeeds.first.isEmpty() -> BrowseNotice.EMPTY_LIBRARY
            hasRemote && !signedIn -> BrowseNotice.SIGNED_OUT
            hasRemote && !isOnline() -> BrowseNotice.OFFLINE
            else -> null
        }
        val tracksByPlaylist = playlistRows.second.groupBy { it.playlistId }
        return BrowseData(
            tracks = catalog,
            notice = notice,
            currentTrackId = player.currentMediaItem?.let(QueueItems::trackIdOf),
            // Web order is oldest-first; Auto shows the most recent favorite on top.
            favorites = favoriteIds.toList(),
            playlists = playlistRows.first.map { pl ->
                PlaylistInfo(pl.id, pl.name, canonical(tracksByPlaylist[pl.id].orEmpty().map { it.trackId }, aliases))
            },
            recents = recentRows.map { it.trackId },
            queue = (0 until player.mediaItemCount).map {
                val item = player.getMediaItemAt(it)
                QueueEntry(item.mediaId, QueueItems.trackIdOf(item))
            },
            podcastFeeds = podcastFeeds.first,
            podcastMedia = podcastFeeds.second,
            carMixes = effectiveMixes,
            carMixesStale = stale && fallback?.mixes?.isNotEmpty() != true,
        )
    }

    /** Local listening history is opt-in (ADR-015); the setting lives in Capacitor Preferences. */
    private fun listeningHistoryEnabled(): Boolean =
        getSharedPreferences("CapacitorStorage", Context.MODE_PRIVATE)
            .getString("listeningHistory", "false") == "true"

    private var lastRecordedTrackId: String? = null

    private fun recordRecent(item: MediaItem?) {
        item ?: return
        if (!listeningHistoryEnabled()) return
        val trackId = QueueItems.trackIdOf(item)
        // Resuming the same song, or a buffering repaint, is not a new play.
        if (trackId == lastRecordedTrackId) return
        lastRecordedTrackId = trackId
        scope.launch {
            try {
                val recorded = withContext(Dispatchers.IO) {
                    // The music Recently played list and the car tree only show songs.
                    if (dao.getById(trackId)?.mediaKind != "music") return@withContext false
                    userDao.recordRecent(trackId, System.currentTimeMillis())
                    userDao.trimRecents(RECENT_LIMIT)
                    true
                }
                if (recorded) notifyBrowseChanged(BrowseIds.RECENTS)
            } catch (e: Exception) {
                android.util.Log.w(TAG, "recordRecent failed", e)
            }
        }
    }

    /** Runs [block] off the session thread and exposes it as a Media3-friendly future. */
    private fun <T> future(label: String, block: suspend () -> T): ListenableFuture<T> {
        val future = SettableFuture.create<T>()
        scope.launch {
            try {
                future.set(block())
            } catch (e: CancellationException) {
                future.cancel(false)
                throw e
            } catch (e: Exception) {
                android.util.Log.w(TAG, "$label failed", e)
                future.setException(e)
            }
        }
        return future
    }

    private fun prefetchCurrent(item: MediaItem?) {
        item ?: return
        val trackId = QueueItems.trackIdOf(item)
        val upcoming = mutableListOf<String>()
        // A song already coming down as a transcode is not fetched a second time as the original.
        if (isRemote(item) && !JellyfinAuth.isTranscodeUrl(item.localConfiguration?.uri?.toString())) upcoming.add(trackId)
        // The songs about to play, in the order they will play (shuffle included), so a
        // dropped connection between songs finds the next one already on the device.
        val current = player.currentMediaItemIndex
        var index = current
        for (step in 0 until PREFETCH_AHEAD) {
            index = player.currentTimeline.getNextWindowIndex(index, player.repeatMode, player.shuffleModeEnabled)
            // The end of the queue, or repeat-one looping back to the song that is playing.
            if (index == C.INDEX_UNSET || index == current) break
            val next = player.getMediaItemAt(index)
            if (isRemote(next)) upcoming.add(QueueItems.trackIdOf(next))
        }
        if (upcoming.isNotEmpty()) resolver.prefetch(upcoming)
    }

    private fun isRemote(item: MediaItem): Boolean =
        item.localConfiguration?.uri?.host?.let { it != "127.0.0.1" } == true

    /** Resolves a queue slot placeholder into a playable item with full metadata. */
    private suspend fun resolveItem(
        item: MediaItem,
        mode: AdaptiveQuality.Mode? = null,
        stalled: Boolean = false,
    ): MediaItem? {
        val trackId = QueueItems.trackIdOf(item)
        val prepared = resolver.prepare(trackId, mode, stalled) ?: return null
        android.util.Log.i(TAG, "resolved $trackId: ${if (!prepared.remote) "device" else if (prepared.transcoded) "transcode" else "original"}")
        val episode = if (prepared.entity.sourceKind == "podcast") {
            podcastDao.getEpisodeByMediaItem(trackId)
        } else {
            null
        }
        val hasVideoAlternate = episode?.alternatesJson?.contains("\"form\":\"video\"") == true
        val entityMeta = MediaMetadata.Builder()
            .setTitle(prepared.entity.title)
            .setArtist(prepared.entity.artist)
            .setAlbumTitle(prepared.entity.album)
            .setAlbumArtist(prepared.entity.albumArtist)
            .setDurationMs(prepared.entity.durationMs.takeIf { it > 0 })
            .setIsPlayable(true)
            .setIsBrowsable(false)
            .setExtras(android.os.Bundle().apply {
                putString(QueueItems.EXTRA_TRACK_ID, trackId)
                putBoolean(EXTRA_JELLYFIN_STREAM, prepared.remote && prepared.entity.sourceKind.startsWith("jellyfin"))
                putString(QueueItems.EXTRA_MEDIA_FORM, prepared.mediaForm ?: prepared.entity.mediaForm)
                putBoolean(
                    QueueItems.EXTRA_VIDEO_AVAILABLE,
                    prepared.entity.mediaForm == "video" || hasVideoAlternate,
                )
                episode?.alternatesJson?.let { putString(QueueItems.EXTRA_ALTERNATES, it) }
            })
        if (prepared.entity.sourceKind == "podcast") {
            prepared.entity.artworkPath
                ?.let { LocalMediaServer.localUri(this@PlaybackService, File(it)) }
                ?.let { entityMeta.setArtworkUri(Uri.parse(it)) }
        } else {
            resolver.artwork(
                prepared.entity.albumId, prepared.entity.jellyfinImageTag,
                ArtKey(prepared.entity.albumArtist ?: prepared.entity.artist, prepared.entity.album),
            )
                ?.let { entityMeta.setArtworkUri(Uri.parse(it)) }
        }
        val entryId = if (QueueItems.isSlot(item)) item.mediaId else QueueItems.newEntryId()
        return MediaItem.Builder()
            .setMediaId(entryId)
            .setUri(Uri.parse(prepared.uri))
            .setMediaMetadata(entityMeta.build())
            .build()
    }

    /** The persisted queue rebuilt into playable items, or null when nothing usable is saved. */
    private suspend fun savedQueue(): MediaSession.MediaItemsWithStartPosition? {
        val saved = queueStore.load() ?: return null
        val items = mutableListOf<MediaItem>()
        val keptOld = mutableListOf<Int>()
        var index = saved.index
        saved.slots.forEachIndexed { i, slot ->
            val resolved = resolveItem(QueueItems.placeholder(slot.entryId, slot.trackId))
            if (resolved != null) {
                items.add(resolved)
                keptOld.add(i)
            } else if (i < saved.index) index -= 1
        }
        if (items.isEmpty()) return null
        pendingShuffle = ShuffleOrders.remap(saved.shuffleOrder, saved.slots.size, keptOld)
            ?.let { PendingShuffle(items.map { it.mediaId }, it) }
        return MediaSession.MediaItemsWithStartPosition(items, index.coerceIn(0, items.size - 1), saved.positionMs)
    }

    private fun restoreQueue() {
        scope.launch {
            try {
                val saved = queueStore.load() ?: return@launch
                val restored = savedQueue() ?: return@launch
                // A controller may have started something while we were resolving.
                if (player.mediaItemCount > 0) return@launch
                player.shuffleModeEnabled = saved.shuffle
                player.repeatMode = saved.repeatMode
                player.setMediaItems(restored.mediaItems, restored.startIndex, restored.startPositionMs)
                player.prepare()
            } catch (e: Exception) {
                android.util.Log.w(TAG, "restoreQueue failed", e)
            }
        }
    }

    /** While playing, records the position every few seconds so a killed process resumes close to where it was. */
    private fun startPositionTicker() {
        positionTicker?.cancel()
        positionTicker = scope.launch {
            while (true) {
                kotlinx.coroutines.delay(POSITION_SAVE_MS)
                if (player.mediaItemCount > 0) {
                    queueStore.savePosition(
                        player.currentMediaItemIndex.coerceAtLeast(0),
                        player.currentPosition.coerceAtLeast(0),
                    )
                    persistPodcastProgress()
                }
            }
        }
    }

    /**
     * Writes per-episode resume positions for the podcast library. The queue store
     * only remembers the current slot, so without this the "In progress" shelf and
     * tapping a different episode would both start from zero.
     */
    private suspend fun persistPodcastProgress(force: Boolean = false) {
        val item = player.currentMediaItem ?: return
        val position = player.currentPosition.coerceAtLeast(0)
        if (position <= 0) return
        try {
            val episode = podcastDao.getEpisodeByMediaItem(QueueItems.trackIdOf(item)) ?: return
            if (episode.completed) return
            val previous = podcastResumeWrites[episode.id] ?: 0L
            if (!force && kotlin.math.abs(position - previous) < PODCAST_RESUME_SAVE_MS) return
            podcastResumeWrites[episode.id] = position
            podcastDao.setResume(episode.id, position, java.time.Instant.now().toString())
        } catch (e: Exception) {
            android.util.Log.w(TAG, "podcast resume persist failed", e)
        }
    }

    /** Records the first time an episode is played, matching the desktop host. */
    private fun maybeMarkPodcastStarted() {
        val item = player.currentMediaItem ?: return
        val trackId = QueueItems.trackIdOf(item)
        if (lastPodcastStartedTrackId == trackId) return
        scope.launch {
            try {
                val episode = podcastDao.getEpisodeByMediaItem(trackId) ?: return@launch
                if (player.currentMediaItem?.let(QueueItems::trackIdOf) != trackId) return@launch
                lastPodcastStartedTrackId = trackId
                podcastDao.markStarted(episode.id, java.time.Instant.now().toString())
            } catch (e: Exception) {
                android.util.Log.w(TAG, "podcast start persist failed", e)
            }
        }
    }

    /** A naturally finished episode is complete and no longer offers resume. */
    private fun markPodcastCompleted(trackId: String) {
        scope.launch {
            try {
                val episode = podcastDao.getEpisodeByMediaItem(trackId) ?: return@launch
                podcastDao.setPlayed(
                    episode.id,
                    true,
                    true,
                    java.time.Instant.now().toString(),
                )
                podcastResumeWrites.remove(episode.id)
            } catch (e: Exception) {
                android.util.Log.w(TAG, "podcast completion persist failed", e)
            }
        }
    }

    /** Appends the next chunk of a windowed browse context when playback nears the end of the queue. */
    private fun extendContext() {
        val tail = contextTail ?: return
        val count = player.mediaItemCount
        if (count == 0) return
        val lastEntry = player.getMediaItemAt(count - 1).mediaId
        if (!tail.continues(lastEntry)) {
            contextTail = null
            return
        }
        if (!tail.due(count - 1 - player.currentMediaItemIndex, player.shuffleModeEnabled)) return
        scope.launch {
            try {
                // Re-check after the suspend point: the queue may have changed meanwhile.
                if (contextTail !== tail || !tail.continues(player.getMediaItemAt(player.mediaItemCount - 1).mediaId)) return@launch
                val items = tail.next().mapNotNull { resolveItem(QueueItems.placeholder(QueueItems.newEntryId(), it)) }
                if (items.isEmpty()) {
                    contextTail = null
                    return@launch
                }
                tail.reanchor(items.last().mediaId)
                player.addMediaItems(items)
                android.util.Log.i(TAG, "context extended by ${items.size}; ${tail.remaining} left")
                if (tail.remaining == 0) contextTail = null
            } catch (e: Exception) {
                android.util.Log.w(TAG, "extendContext failed", e)
            }
        }
    }

    /** A saved shuffle order waiting for its queue to be loaded into the player. */
    private class PendingShuffle(val mediaIds: List<String>, val order: List<Int>)

    private var pendingShuffle: PendingShuffle? = null

    /**
     * Re-applies a saved shuffle order once the matching queue is in the player.
     * Returns true when it did, so the caller skips persisting the not-yet-restored
     * order; the timeline change the new order causes persists the right one.
     */
    private fun applyPendingShuffle(): Boolean {
        val pending = pendingShuffle ?: return false
        if (player.mediaItemCount == 0) return false
        pendingShuffle = null
        val matches = player.mediaItemCount == pending.mediaIds.size &&
            pending.mediaIds.indices.all { player.getMediaItemAt(it).mediaId == pending.mediaIds[it] }
        if (!matches) return false
        player.setShuffleOrder(DefaultShuffleOrder(pending.order.toIntArray(), System.nanoTime()))
        return true
    }

    /** Playlist indices in the player's shuffled play order. */
    private fun currentShuffleOrder(): List<Int> {
        val timeline = player.currentTimeline
        val order = ArrayList<Int>(timeline.windowCount)
        var i = timeline.getFirstWindowIndex(true)
        while (i != C.INDEX_UNSET && order.size <= timeline.windowCount) {
            order.add(i)
            i = timeline.getNextWindowIndex(i, Player.REPEAT_MODE_OFF, true)
        }
        return order
    }

    private fun persistQueue() {
        try {
            if (player.mediaItemCount == 0) return
            val slots = (0 until player.mediaItemCount).map {
                val item = player.getMediaItemAt(it)
                QueueSlot(item.mediaId, QueueItems.trackIdOf(item))
            }
            queueStore.save(
                SavedQueue(
                    slots = slots,
                    index = player.currentMediaItemIndex.coerceAtLeast(0),
                    positionMs = player.currentPosition.coerceAtLeast(0),
                    shuffle = player.shuffleModeEnabled,
                    repeatMode = player.repeatMode,
                    shuffleOrder = currentShuffleOrder().takeIf { ShuffleOrders.isPermutation(it, slots.size) },
                ),
            )
        } catch (e: Exception) {
            android.util.Log.w(TAG, "persistQueue failed", e)
        }
    }

    private fun ChildStyle.hint(): Int = when (this) {
        ChildStyle.GRID -> MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_GRID_ITEM
        ChildStyle.LIST -> MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM
    }

    private fun toMediaItem(node: BrowseNode): MediaItem {
        val metadataBuilder = MediaMetadata.Builder()
            .setTitle(node.title)
            .apply { node.subtitle?.let { setArtist(it) } }
            .apply { node.trackNumber?.let { setTrackNumber(it) } }
            .setIsBrowsable(!node.playable)
            .setIsPlayable(node.playable)
        node.childStyle?.let { style ->
            metadataBuilder.setExtras(
                android.os.Bundle().apply {
                    putInt(MediaConstants.EXTRAS_KEY_CONTENT_STYLE_BROWSABLE, style.hint())
                    putInt(MediaConstants.EXTRAS_KEY_CONTENT_STYLE_PLAYABLE, MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM)
                },
            )
        }
        val carArt = when {
            node.id in BrowseIds.ROOT_FOLDERS || node.id.startsWith("car-mix::") ->
                CarArt.tile(this, node.id, node.title)
            else -> null
        }
        val artUrl = carArt?.let { LocalMediaServer.localUri(this, File(it)) }
            ?: node.podcastArtworkPath?.let { LocalMediaServer.localUri(this, File(it)) }
            ?: resolver.artwork(node.albumId, node.imageTag, node.art)
        if (artUrl != null) {
            metadataBuilder.setArtworkUri(Uri.parse(artUrl))
        }
        val metadata = metadataBuilder.build()
        val builder = MediaItem.Builder()
            .setMediaId(node.id)
            .setMediaMetadata(metadata)
        if (node.playable) {
            builder.setRequestMetadata(
                MediaItem.RequestMetadata.Builder()
                    .setMediaUri(Uri.parse("statocyst://track/${node.trackId ?: node.id}"))
                    .build(),
            )
        }
        return builder.build()
    }

    private fun mayBrowse(browser: MediaSession.ControllerInfo): Boolean {
        val allowed = ControllerPolicy.mayBrowse(
            browser.packageName,
            packageName,
            browser.isTrusted,
            BrowseAccess.allowed(this),
        )
        if (!allowed) {
            android.util.Log.w(TAG, "browse denied for ${browser.packageName}")
            BrowseAccess.recordDenied(this, browser.packageName)
        }
        return allowed
    }

    private fun <T : Any> deniedBrowse(): ListenableFuture<LibraryResult<T>> =
        Futures.immediateFuture(LibraryResult.ofError(LibraryResult.RESULT_ERROR_PERMISSION_DENIED))

    private inner class LibrarySessionCallback :
        MediaLibraryService.MediaLibrarySession.Callback {

        override fun onGetLibraryRoot(
            session: MediaLibraryService.MediaLibrarySession,
            browser: MediaSession.ControllerInfo,
            params: MediaLibraryService.LibraryParams?,
        ): ListenableFuture<LibraryResult<MediaItem>> =
            if (!mayBrowse(browser)) deniedBrowse() else Futures.immediateFuture(
                LibraryResult.ofItem(
                    toMediaItem(BrowseTree.root()),
                    // Defaults for every folder; folders override them with their own hints.
                    MediaLibraryService.LibraryParams.Builder()
                        .setExtras(
                            android.os.Bundle().apply {
                                putInt(
                                    MediaConstants.EXTRAS_KEY_CONTENT_STYLE_BROWSABLE,
                                    MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM,
                                )
                                putInt(
                                    MediaConstants.EXTRAS_KEY_CONTENT_STYLE_PLAYABLE,
                                    MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM,
                                )
                            },
                        )
                        .setOffline(true)
                        .build(),
                ),
            )

        override fun onConnect(
            session: MediaSession,
            controller: MediaSession.ControllerInfo,
        ): MediaSession.ConnectionResult {
            // Every controller connects (system UI, Bluetooth, Wear, Android Auto all need
            // playback), but the custom commands mutate state, so only trusted controllers,
            // this app, and the known car/system packages receive them.
            val commandsBuilder = MediaSession.ConnectionResult.DEFAULT_SESSION_AND_LIBRARY_COMMANDS.buildUpon()
            if (ControllerPolicy.mayBrowse(controller.packageName, packageName, controller.isTrusted, BrowseAccess.allowed(this@PlaybackService))) {
                commandsBuilder
                    .add(SessionCommand(CMD_SHUFFLE, android.os.Bundle.EMPTY))
                    .add(SessionCommand(CMD_REPEAT, android.os.Bundle.EMPTY))
                    .add(SessionCommand(CMD_FAVORITE, android.os.Bundle.EMPTY))
            }
            val commands = commandsBuilder.build()
            return MediaSession.ConnectionResult.AcceptedResultBuilder(session)
                .setAvailableSessionCommands(commands)
                .setMediaButtonPreferences(buttons())
                .build()
        }

        override fun onCustomCommand(
            session: MediaSession,
            controller: MediaSession.ControllerInfo,
            customCommand: SessionCommand,
            args: android.os.Bundle,
        ): ListenableFuture<SessionResult> {
            when (customCommand.customAction) {
                CMD_SHUFFLE -> player.shuffleModeEnabled = !player.shuffleModeEnabled
                CMD_REPEAT -> player.repeatMode = when (player.repeatMode) {
                    Player.REPEAT_MODE_OFF -> Player.REPEAT_MODE_ALL
                    Player.REPEAT_MODE_ALL -> Player.REPEAT_MODE_ONE
                    else -> Player.REPEAT_MODE_OFF
                }
                CMD_FAVORITE -> toggleCurrentFavorite()
                else -> return Futures.immediateFuture(SessionResult(SessionResult.RESULT_ERROR_NOT_SUPPORTED))
            }
            return Futures.immediateFuture(SessionResult(SessionResult.RESULT_SUCCESS))
        }

        override fun onPlaybackResumption(
            mediaSession: MediaSession,
            controller: MediaSession.ControllerInfo,
        ): ListenableFuture<MediaSession.MediaItemsWithStartPosition> =
            future("onPlaybackResumption") {
                savedQueue() ?: throw UnsupportedOperationException("nothing to resume")
            }

        override fun onSearch(
            session: MediaLibraryService.MediaLibrarySession,
            browser: MediaSession.ControllerInfo,
            query: String,
            params: MediaLibraryService.LibraryParams?,
        ): ListenableFuture<LibraryResult<Void>> = future("onSearch($query)") {
            if (!mayBrowse(browser)) return@future LibraryResult.ofError(LibraryResult.RESULT_ERROR_PERMISSION_DENIED)
            val count = BrowseTree.search(query, browseData()).size
            session.notifySearchResultChanged(browser, query, count, params)
            LibraryResult.ofVoid()
        }

        override fun onGetSearchResult(
            session: MediaLibraryService.MediaLibrarySession,
            browser: MediaSession.ControllerInfo,
            query: String,
            page: Int,
            pageSize: Int,
            params: MediaLibraryService.LibraryParams?,
        ): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> = future("onGetSearchResult($query)") {
            if (!mayBrowse(browser)) return@future LibraryResult.ofError(LibraryResult.RESULT_ERROR_PERMISSION_DENIED)
            LibraryResult.ofItemList(
                BrowseTree.searchResult(query, browseData(), page, pageSize).map(::toMediaItem),
                params,
            )
        }

        override fun onGetItem(
            session: MediaLibraryService.MediaLibrarySession,
            browser: MediaSession.ControllerInfo,
            mediaId: String,
        ): ListenableFuture<LibraryResult<MediaItem>> {
            return future("onGetItem($mediaId)") {
                if (!mayBrowse(browser)) return@future LibraryResult.ofError(LibraryResult.RESULT_ERROR_PERMISSION_DENIED)
                val node = BrowseTree.node(mediaId, browseData())
                if (node != null) LibraryResult.ofItem(toMediaItem(node), null)
                else LibraryResult.ofError(LibraryResult.RESULT_ERROR_BAD_VALUE)
            }
        }

        override fun onGetChildren(
            session: MediaLibraryService.MediaLibrarySession,
            browser: MediaSession.ControllerInfo,
            parentId: String,
            page: Int,
            pageSize: Int,
            params: MediaLibraryService.LibraryParams?,
        ): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> {
            return future("onGetChildren($parentId)") {
                if (!mayBrowse(browser)) return@future LibraryResult.ofError(LibraryResult.RESULT_ERROR_PERMISSION_DENIED)
                val children = BrowseTree.children(parentId, browseData(), page, pageSize).map(::toMediaItem)
                LibraryResult.ofItemList(children, params)
            }
        }

        /**
         * "Play" from a browse list: a queue row jumps within the current queue, and a
         * track listed in a folder queues that folder around it, so next/previous work.
         */
        override fun onSetMediaItems(
            mediaSession: MediaSession,
            controller: MediaSession.ControllerInfo,
            mediaItems: MutableList<MediaItem>,
            startIndex: Int,
            startPositionMs: Long,
        ): ListenableFuture<MediaSession.MediaItemsWithStartPosition> {
            val only = mediaItems.singleOrNull()
            if (only != null && only.mediaId.isEmpty()) {
                val meta = only.requestMetadata
                val extras = meta.extras
                val title = extras?.getString(android.provider.MediaStore.EXTRA_MEDIA_TITLE).orEmpty().trim()
                val artist = extras?.getString(android.provider.MediaStore.EXTRA_MEDIA_ARTIST).orEmpty().trim()
                val album = extras?.getString(android.provider.MediaStore.EXTRA_MEDIA_ALBUM).orEmpty().trim()
                if (meta.searchQuery != null || title.isNotEmpty() || artist.isNotEmpty() || album.isNotEmpty()) {
                    val query = meta.searchQuery.orEmpty()
                    return future("voice") {
                        val result = playFromVoice(query, title, artist, album)
                        if (result.mediaItems.isEmpty()) {
                            // Nothing matched: report it, but fail the request instead of returning an
                            // empty list, which Media3 would apply as "clear the queue".
                            val requested = VoiceFeedback.requestedOf(query, title, artist, album)
                            mediaSession.sendError(controller, VoiceFeedback.noMatchError(requested))
                            throw VoiceNoMatchException(VoiceFeedback.notFoundMessage(requested))
                        }
                        result
                    }
                }
            }
            val radioSeed = only?.mediaId?.let(BrowseIds::radioSeed)
            if (radioSeed != null) {
                return future("radio($radioSeed)") { playRadio(radioSeed) }
            }
            val queueEntry = only?.mediaId?.let(BrowseIds::queueEntryId)
            val context = only?.mediaId?.let(BrowseIds::contextOf)
            val trackId = only?.mediaId?.let(BrowseIds::trackEntityId)
            if (queueEntry == null && (context == null || trackId == null)) {
                return super.onSetMediaItems(mediaSession, controller, mediaItems, startIndex, startPositionMs)
            }
            return future("onSetMediaItems(${only?.mediaId})") {
                if (queueEntry != null) {
                    val current = (0 until player.mediaItemCount).map { player.getMediaItemAt(it) }
                    val at = current.indexOfFirst { it.mediaId == queueEntry }
                    if (at < 0) return@future MediaSession.MediaItemsWithStartPosition(emptyList(), C.INDEX_UNSET, C.TIME_UNSET)
                    return@future MediaSession.MediaItemsWithStartPosition(current, at, 0L)
                }
                val ids = BrowseTree.contextTrackIds(context!!, browseData())
                val at = ids?.indexOf(trackId!!) ?: -1
                if (ids == null || at < 0) {
                    val single = listOfNotNull(resolveItem(only!!))
                    if (single.isEmpty()) missingSession(trackId!!)
                    return@future MediaSession.MediaItemsWithStartPosition(single, 0, 0L)
                }
                val (windowIds, windowAt) = BrowseTree.window(ids, at)
                val items = windowIds.mapNotNull { id ->
                    resolveItem(QueueItems.placeholder(QueueItems.newEntryId(), id))
                }
                if (items.none { QueueItems.trackIdOf(it) == trackId } && missingSession(trackId!!)) {
                    contextTail = null
                    return@future MediaSession.MediaItemsWithStartPosition(emptyList(), C.INDEX_UNSET, C.TIME_UNSET)
                }
                // Dropped (unresolvable) items before the target shift its index.
                val target = items.indexOfFirst { QueueItems.trackIdOf(it) == trackId }.coerceAtLeast(0)
                contextTail = if (items.isEmpty()) null
                else ContextTail.after(ids, (at - windowAt) + windowIds.size, items.last().mediaId)
                MediaSession.MediaItemsWithStartPosition(items, if (items.isEmpty()) C.INDEX_UNSET else target.coerceAtMost(items.size - 1), 0L).also {
                    android.util.Log.i(TAG, "play $trackId from $context: ${items.size} queued (window at $windowAt)")
                }
            }
        }

        /** Queues a song radio: the seed first, then similar songs. Nothing is queued when the seed is gone. */
        private suspend fun playRadio(seedId: String): MediaSession.MediaItemsWithStartPosition {
            val radio = RadioBuilder(this@PlaybackService).build(seedId)
            val items = radio?.trackIds.orEmpty().mapNotNull { resolveItem(QueueItems.placeholder(QueueItems.newEntryId(), it)) }
            android.util.Log.i(TAG, "radio $seedId: ${items.size} tracks via ${radio?.source}")
            player.shuffleModeEnabled = false
            return MediaSession.MediaItemsWithStartPosition(items, if (items.isEmpty()) C.INDEX_UNSET else 0, 0L)
        }

        /**
         * "Play X" from Assistant / the car mic. A request that names a song starts a radio from
         * it; "play music" (or an empty query) starts a radio from a favorite or recent song; an
         * artist or album name plays that artist/album. Only an empty library queues nothing.
         */
        private suspend fun playFromVoice(query: String, title: String, artist: String, album: String): MediaSession.MediaItemsWithStartPosition {
            val data = browseData()
            if (title.isEmpty() && artist.isEmpty() && album.isEmpty() && RadioScorer.isGenericRequest(query)) {
                val known = data.tracks.map { it.id }.toSet()
                val pool = (data.favorites + data.recents).distinct().filter { it in known }
                val seed = pool.ifEmpty { known.toList() }.randomOrNull()
                    ?: return MediaSession.MediaItemsWithStartPosition(emptyList(), C.INDEX_UNSET, 0L)
                android.util.Log.i(TAG, "voice \"$query\": generic request, radio from $seed")
                return playRadio(seed)
            }
            RadioScorer.seedQueryOf(query)?.takeIf { it.isNotEmpty() }
                ?.let { BrowseTree.voiceTracks(it, data).firstOrNull() }
                ?.let { return playRadio(it) }
            val match = withContext(Dispatchers.Default) { BrowseTree.voiceMatch(query, data, title, artist, album) }
            if (match.song && match.ids.isNotEmpty()) {
                android.util.Log.i(TAG, "voice \"$query\": song ${match.ids.first()}, starting radio")
                val radio = playRadio(match.ids.first())
                if (radio.mediaItems.isNotEmpty()) return radio
            }
            val items = match.ids.mapNotNull { resolveItem(QueueItems.placeholder(QueueItems.newEntryId(), it)) }
            android.util.Log.i(TAG, "voice \"$query\": ${items.size} tracks")
            return MediaSession.MediaItemsWithStartPosition(items, if (items.isEmpty()) C.INDEX_UNSET else 0, 0L)
        }

        /**
         * Turns queue placeholders (WebView) and browse items (Android Auto) into
         * playable slots. Resolution is async so the session thread never blocks.
         * Unresolvable items are dropped; controllers re-sync from the queue event.
         */
        override fun onAddMediaItems(
            mediaSession: MediaSession,
            controller: MediaSession.ControllerInfo,
            mediaItems: MutableList<MediaItem>,
        ): ListenableFuture<MutableList<MediaItem>> {
            return future("onAddMediaItems") {
                mediaItems.mapNotNull { item ->
                    resolveItem(item).also {
                        if (it == null) android.util.Log.w(TAG, "dropping unresolvable ${item.mediaId}")
                    }
                }.toMutableList()
            }
        }
    }

    companion object {
        private const val TAG = "PlaybackService"
        private const val EXTRA_JELLYFIN_STREAM = "statocyst.jellyfinStream"
        /** How many upcoming songs are fetched onto the device while the current one plays. */
        private const val PREFETCH_AHEAD = 5
        private const val POSITION_SAVE_MS = 5_000L
        private const val PODCAST_RESUME_SAVE_MS = 5_000L
        /** Buffering this long at the start of a song means the connection cannot carry the original. */
        private const val STALL_MS = 6_000L
        /** A transcode cannot be seeked into, so it is only taken within this far of the start. */
        private const val TRANSCODE_START_MS = 5_000L
        /** Re-check a dead network at least this often even when the callback does not fire. */
        private const val NETWORK_POLL_MS = 30_000L
        private const val CHANNEL_ID = "statocyst_media"
        private const val RECENT_LIMIT = 100
        private const val CMD_SHUFFLE = "statocyst.shuffle"
        private const val CMD_REPEAT = "statocyst.repeat"
        const val CMD_FAVORITE = "statocyst.favorite"

        /** Set by the WebView plugin so favorites toggled from the car reach the web layer. */
        @Volatile
        var favoritesListener: ((List<String>) -> Unit)? = null

        @Volatile
        private var instance: PlaybackService? = null

        // Diagnostics run off the player thread. Keep only counts and transport flags.
        @Volatile
        var queueEntryCount: Int = 0
            private set

        @Volatile
        internal var lastQueueEnd: QueueEnd? = null
            private set

        /** True while playback is held waiting for a network; surfaced as `waiting-network`. */
        @Volatile
        var networkHold: Boolean = false

        /** Library sync finished: re-read the catalog and refresh every browse folder. */
        fun onCatalogChanged() = instance?.let { svc ->
            svc.scope.launch {
                svc.dropCatalogCache()
                svc.notifyBrowseChanged(*BrowseIds.ROOT_FOLDERS.toTypedArray())
            }
        }

        /** A song finished downloading into the cache: queued entries still streaming it switch to the copy. */
        fun onTrackCached(trackId: String) = instance?.let { svc ->
            svc.scope.launch {
                val current = svc.player.currentMediaItemIndex
                for (i in 0 until svc.player.mediaItemCount) {
                    // The song playing now is left alone rather than interrupted for a better source.
                    if (i != current && QueueItems.trackIdOf(svc.player.getMediaItemAt(i)) == trackId) svc.refreshItem(i)
                }
            }
        }

        /**
         * The streaming quality setting changed: apply it to the queue now instead of only to
         * songs resolved later. Switching to Lossless swaps every transcode, the playing song
         * included (at its current position, as the original can be joined anywhere), for the
         * original. Switching to Adaptive re-decides the next few songs and leaves the playing one alone.
         */
        fun onQualityChanged() = instance?.let { svc ->
            svc.scope.launch {
                val auto = AdaptiveQuality.isAuto(svc)
                val current = svc.player.currentMediaItemIndex
                for (i in 0 until svc.player.mediaItemCount) {
                    if (auto) {
                        // Later songs are decided again when they start; only the next few are worth it now.
                        if (i > current && i <= current + 3) svc.refreshItem(i)
                    } else if (JellyfinAuth.isTranscodeUrl(svc.player.getMediaItemAt(i).localConfiguration?.uri?.toString())) {
                        svc.refreshItem(i, AdaptiveQuality.Mode.DIRECT)
                    }
                }
            }
        }

        /** Favorites/playlists were replaced by the web layer. */
        fun onUserStateChanged() = instance?.let { svc ->
            svc.scope.launch {
                svc.loadFavorites()
                svc.notifyBrowseChanged(
                    BrowseIds.ROOT,
                    BrowseIds.FOR_YOU,
                    BrowseIds.FAVORITES,
                    BrowseIds.PLAYLISTS,
                )
            }
        }
    }
}
