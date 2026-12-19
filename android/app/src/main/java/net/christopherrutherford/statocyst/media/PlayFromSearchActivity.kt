package net.christopherrutherford.statocyst.media

import android.app.Activity
import android.app.SearchManager
import android.content.ComponentName
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.widget.Toast
import android.provider.MediaStore
import androidx.core.content.ContextCompat
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.session.MediaController
import androidx.media3.session.SessionError
import androidx.media3.session.SessionToken

/** Direct phone Assistant intents use the same request metadata as Android Auto. */
class PlayFromSearchActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (intent.action != MediaStore.INTENT_ACTION_MEDIA_PLAY_FROM_SEARCH || savedInstanceState != null) {
            finish()
            return
        }
        val fields = Bundle()
        for (key in listOf(MediaStore.EXTRA_MEDIA_TITLE, MediaStore.EXTRA_MEDIA_ARTIST, MediaStore.EXTRA_MEDIA_ALBUM)) {
            intent.getStringExtra(key)?.let { fields.putString(key, it) }
        }
        val request = MediaItem.RequestMetadata.Builder()
            .setSearchQuery(intent.getStringExtra(SearchManager.QUERY).orEmpty())
            .setExtras(fields)
            .build()
        val token = SessionToken(this, ComponentName(this, PlaybackService::class.java))
        val appContext = applicationContext
        val handler = Handler(Looper.getMainLooper())
        // The controller must outlive this invisible activity: a "nothing found" error
        // arrives after the request round-trips to the service.
        val future = MediaController.Builder(appContext, token)
            .setListener(object : MediaController.Listener {
                override fun onError(controller: MediaController, sessionError: SessionError) {
                    Toast.makeText(appContext, sessionError.message, Toast.LENGTH_LONG).show()
                }
            })
            .buildAsync()
        future.addListener({
            try {
                val controller = future.get()
                // Start playback only once the service accepted the request. A
                // "nothing found" request is rejected and the queue is unchanged, so
                // an unconditional play() resumed whatever was paused before.
                controller.addListener(object : Player.Listener {
                    override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
                        if (reason != Player.MEDIA_ITEM_TRANSITION_REASON_PLAYLIST_CHANGED) return
                        controller.removeListener(this)
                        controller.prepare()
                        controller.play()
                    }
                })
                controller.setMediaItem(MediaItem.Builder().setRequestMetadata(request).build())
                handler.postDelayed({ MediaController.releaseFuture(future) }, RELEASE_DELAY_MS)
            } catch (e: Exception) {
                android.util.Log.w("PlayFromSearch", "Could not start playback", e)
                MediaController.releaseFuture(future)
            } finally {
                finish()
            }
        }, ContextCompat.getMainExecutor(this))
    }

    private companion object {
        const val RELEASE_DELAY_MS = 5_000L
    }
}
