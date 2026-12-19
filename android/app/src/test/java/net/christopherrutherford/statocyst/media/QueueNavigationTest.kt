package net.christopherrutherford.statocyst.media

import androidx.media3.common.Player
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class QueueNavigationTest {
    @Test
    fun repeatOneNavigatesLikeRepeatAll() {
        assertEquals(Player.REPEAT_MODE_ALL, QueueNavigation.navigationRepeatMode(Player.REPEAT_MODE_ONE))
        assertEquals(Player.REPEAT_MODE_OFF, QueueNavigation.navigationRepeatMode(Player.REPEAT_MODE_OFF))
        assertEquals(Player.REPEAT_MODE_ALL, QueueNavigation.navigationRepeatMode(Player.REPEAT_MODE_ALL))
    }

    @Test
    fun previousRestartsAfterThreeSecondsOrWithoutAPreviousItem() {
        assertTrue(QueueNavigation.shouldRestart(3_001, hasPrevious = true))
        assertFalse(QueueNavigation.shouldRestart(3_000, hasPrevious = true))
        assertFalse(QueueNavigation.shouldRestart(0, hasPrevious = true))
        assertTrue(QueueNavigation.shouldRestart(0, hasPrevious = false))
    }
}
