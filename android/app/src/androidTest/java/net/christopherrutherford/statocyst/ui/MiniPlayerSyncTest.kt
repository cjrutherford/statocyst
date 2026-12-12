package net.christopherrutherford.statocyst.ui

import android.Manifest
import android.os.Build
import android.os.SystemClock
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import net.christopherrutherford.statocyst.MainActivity
import net.christopherrutherford.statocyst.db.MediaItemEntity
import net.christopherrutherford.statocyst.db.StatocystDatabase
import net.christopherrutherford.statocyst.media.PlaybackService
import net.christopherrutherford.statocyst.media.QueueStore
import net.christopherrutherford.statocyst.media.TestAudio
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

@RunWith(AndroidJUnit4::class)
class MiniPlayerSyncTest {
    @Test fun firstLaunchMirrorsPlaybackBeforeAnyWebViewReload() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val context = inst.targetContext
        if (Build.VERSION.SDK_INT >= 33) {
            inst.uiAutomation.grantRuntimePermission(context.packageName, Manifest.permission.POST_NOTIFICATIONS)
        }
        val id = "zz-mini-${UUID.randomUUID()}"
        val dao = StatocystDatabase.getInstance(context).mediaItemDao()
        val store = QueueStore(context)
        val savedQueue = store.load()
        val file = TestAudio.writeSilence(File(context.filesDir, "library/$id.wav"), seconds = 60)
        try {
            runBlocking {
                dao.upsert(MediaItemEntity(
                    id = id, sourceId = "local", path = file.absolutePath, pathKey = id, fileName = file.name,
                    ext = "wav", sizeBytes = file.length(), mtimeMs = 0, title = id, artist = "Mini player test",
                    album = "Test", albumArtist = null, trackNo = 1, discNo = null, year = null, genre = null,
                    durationMs = 60000, bitrate = null, sampleRate = null, channels = null, codec = null,
                    format = "wav", artworkPath = null, jellyfinImageTag = null, sourceKind = "local",
                    sourceLabel = "Test", addedAt = "", updatedAt = "", missing = false, albumId = null,
                ))
            }
            PlaybackService.onCatalogChanged()
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                fun js(expression: String): String {
                    val result = CompletableFuture<String>()
                    scenario.onActivity { it.bridge.webView.evaluateJavascript(expression) { value -> result.complete(value) } }
                    return result.get(5, TimeUnit.SECONDS)
                }
                fun await(expression: String) {
                    val deadline = SystemClock.uptimeMillis() + 15000
                    while (SystemClock.uptimeMillis() < deadline) {
                        if (js("Boolean($expression)") == "true") return
                        SystemClock.sleep(100)
                    }
                    throw AssertionError("Timed out waiting for $expression")
                }
                await("document.querySelector('#library-search')")
                js("const input=document.querySelector('#library-search'); input.value='$id'; input.dispatchEvent(new Event('input',{bubbles:true}))")
                val play = "document.querySelector('.track-row .song, .track-row .icon-btn--play')"
                await("$play?.getAttribute('aria-label').includes('$id')")
                js("$play.click()")
                val button = "document.querySelector('.player__play')"
                try {
                    await("document.querySelector('.player__title')?.innerText === '$id' && $button?.getAttribute('aria-label') === 'Pause'")
                    await("Number(document.querySelector('.range--seek')?.value) > 0")
                    js("$button.click()")
                    await("$button.getAttribute('aria-label') === 'Play' && !$button.disabled")

                    // A later navigation must discard old subscriptions and attach fresh ones.
                    val origin = js("performance.timeOrigin")
                    js("location.reload()")
                    await("performance.timeOrigin !== $origin && document.querySelector('.player__title')?.innerText === '$id'")
                    js("$button.click()")
                    await("$button.getAttribute('aria-label') === 'Pause'")
                    await("Number(document.querySelector('.range--seek')?.value) > 1500")
                } finally {
                    js("window.Capacitor.Plugins.Statocyst.stop()")
                }
            }
        } finally {
            runBlocking { dao.deleteById(id) }
            PlaybackService.onCatalogChanged()
            store.clear()
            savedQueue?.let(store::save)
            file.delete()
        }
    }
}
