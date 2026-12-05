package net.christopherrutherford.statocyst

import android.app.Application
import net.christopherrutherford.statocyst.relay.RelayService

class StatocystApp : Application() {
    override fun onCreate() {
        super.onCreate()
        // Playback, downloads and Android Auto start this process without the web layer; relay routing must still work.
        RelayService.attach(this)
    }
}
