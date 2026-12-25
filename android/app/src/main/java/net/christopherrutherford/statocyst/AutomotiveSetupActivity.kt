package net.christopherrutherford.statocyst

import net.christopherrutherford.statocyst.automotive.DrivingStateMonitor

/** Private, parked-only Capacitor host for the existing Jellyfin setup panel. */
class AutomotiveSetupActivity : MainActivity() {
    private val driving by lazy { DrivingStateMonitor(this) }

    override fun load() {
        driving.start { restricted -> if (restricted) finish() }
        if (driving.restricted) {
            finish()
            return
        }
        super.load()
    }

    override fun onDestroy() {
        driving.stop()
        super.onDestroy()
    }
}
