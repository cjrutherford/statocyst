package net.christopherrutherford.statocyst.media

import android.app.Activity
import android.app.SearchManager
import android.content.ComponentName
import android.os.Bundle
import android.provider.MediaStore
import androidx.core.content.ContextCompat
import androidx.media3.common.MediaItem
import androidx.media3.session.MediaController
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
        val future = MediaController.Builder(applicationContext, token).buildAsync()
        future.addListener({
            try {
                val controller = future.get()
                controller.setMediaItem(MediaItem.Builder().setRequestMetadata(request).build())
                controller.prepare()
                controller.play()
            } catch (e: Exception) {
                android.util.Log.w("PlayFromSearch", "Could not start playback", e)
            } finally {
                MediaController.releaseFuture(future)
                finish()
            }
        }, ContextCompat.getMainExecutor(this))
    }
}
