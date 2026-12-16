package net.christopherrutherford.statocyst.media

import androidx.media3.common.Player
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class QueueContinuityTest {
    @Test
    fun appendingKeepsTheEntireUpcomingQueueWhileTheNewSongResolves() {
        val old = listOf("playing", "next", "later")
        assertEquals(listOf(QueueEdit(3, 3, 3, 4)), QueueContinuity.edits(old, old + "new", 0, 0))
        assertEquals(emptyList<QueueEdit>(), QueueContinuity.edits(old, old, 0, 0))
    }

    @Test
    fun editsOnBothSidesNeverRemoveThePlayingSlotOrExposeAnEmptyTail() {
        val old = listOf("a", "b", "playing", "c", "d")
        val requested = listOf("c", "playing", "b", "new", "d")
        val queue = old.toMutableList()
        for (edit in QueueContinuity.edits(old, requested, 2, 1)) {
            val range = queue.subList(edit.from, edit.until)
            check("playing" !in range)
            range.clear()
            range.addAll(requested.subList(edit.sourceFrom, edit.sourceUntil))
            check(queue.indexOf("playing") < queue.lastIndex)
        }
        assertEquals(requested, queue)
    }

    @Test
    fun prematureEndAdvancesExactlyOneSlot() {
        assertEquals(43, QueueContinuity.nextAfterEnd(42, 100, true, false, Player.REPEAT_MODE_OFF))
    }

    @Test
    fun respectsPauseEndOfQueueAndOtherPlayModes() {
        assertNull(QueueContinuity.nextAfterEnd(42, 100, false, false, Player.REPEAT_MODE_OFF))
        assertNull(QueueContinuity.nextAfterEnd(99, 100, true, false, Player.REPEAT_MODE_OFF))
        assertNull(QueueContinuity.nextAfterEnd(-1, 0, true, false, Player.REPEAT_MODE_OFF))
        assertNull(QueueContinuity.nextAfterEnd(42, 100, true, true, Player.REPEAT_MODE_OFF))
        assertNull(QueueContinuity.nextAfterEnd(42, 100, true, false, Player.REPEAT_MODE_ONE))
        assertNull(QueueContinuity.nextAfterEnd(42, 100, true, false, Player.REPEAT_MODE_ALL))
    }
}
