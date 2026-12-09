package net.christopherrutherford.statocyst.media

import androidx.media3.common.C
import androidx.media3.exoplayer.source.ShuffleOrder
import androidx.media3.exoplayer.source.ShuffleOrder.DefaultShuffleOrder
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A source swap on a queue slot is, inside ExoPlayer, an insert of the new item after the
 * old one followed by removal of the old one. The service swaps the playing song's source on
 * every song change, so this plays a shuffled queue the way the player does.
 */
class ShuffleReplaceTest {
    private fun ShuffleOrder.toList(): List<Int> {
        val out = mutableListOf<Int>()
        var i = firstIndex
        while (i != C.INDEX_UNSET) {
            out.add(i)
            i = getNextIndex(i)
        }
        return out
    }

    /** Queue slots in the order shuffle play visits them, swapping the playing song's source at each one. */
    private fun playOrder(size: Int, seed: Long, keepOrder: Boolean): List<Int> {
        var order: ShuffleOrder = DefaultShuffleOrder(size, seed)
        var current = order.firstIndex
        val heard = mutableListOf<Int>()
        // Bounded: a scrambled order can loop back over songs already heard.
        while (current != C.INDEX_UNSET && heard.size < size * 3) {
            heard.add(current)
            val saved = order.toList()
            // ExoPlayer's replaceMediaItems for an item whose URI changed: add, then remove.
            order = order.cloneAndInsert(current + 1, 1).cloneAndRemove(current, current + 1)
            if (keepOrder && ShuffleOrders.isPermutation(saved, order.length)) {
                order = DefaultShuffleOrder(saved.toIntArray(), seed)
            }
            current = order.getNextIndex(current)
        }
        return heard
    }

    private fun playsEachSongOnce(heard: List<Int>, size: Int) =
        heard.size == size && heard.toSet() == (0 until size).toSet()

    @Test
    fun swappingSourcesScramblesShufflePlay() {
        val orders = (1L..50L).map { playOrder(100, it, keepOrder = false) }
        // Without the fix shuffle play ends a few songs in, or skips some and repeats others.
        assertTrue(orders.none { playsEachSongOnce(it, 100) })
        assertTrue(orders.any { it.size < 10 })
    }

    @Test
    fun keepingTheSavedOrderPlaysEverySongOnce() {
        for (seed in 1L..50L) assertTrue(playsEachSongOnce(playOrder(100, seed, keepOrder = true), 100))
    }
}
