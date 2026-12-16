package net.christopherrutherford.statocyst.media

import androidx.media3.common.Player

internal data class QueueEnd(
    val index: Int,
    val count: Int,
    val nextIndex: Int,
    val playWhenReady: Boolean,
    val shuffle: Boolean,
    val repeatMode: Int,
    val recoveryRequested: Boolean,
)

/** A replacement in the old queue using a slice of the requested queue. */
internal data class QueueEdit(val from: Int, val until: Int, val sourceFrom: Int, val sourceUntil: Int)

internal object QueueContinuity {
    /**
     * Keep the playing slot and unchanged neighbours in the player. Apply the right
     * side first so changing the left side cannot shift the indices of a pending edit.
     */
    fun edits(old: List<String>, requested: List<String>, at: Int, target: Int): List<QueueEdit> = buildList {
        fun change(start: Int, end: Int, newStart: Int, newEnd: Int) {
            var left = start
            var right = end
            var first = newStart
            var last = newEnd
            while (left < right && first < last && old[left] == requested[first]) {
                left++
                first++
            }
            while (left < right && first < last && old[right - 1] == requested[last - 1]) {
                right--
                last--
            }
            if (left != right || first != last) add(QueueEdit(left, right, first, last))
        }
        change(at + 1, old.size, target + 1, requested.size)
        change(0, at, 0, target)
    }

    /** Only a premature end in ordinary sequential playback warrants a corrective seek. */
    fun nextAfterEnd(index: Int, count: Int, playWhenReady: Boolean, shuffle: Boolean, repeat: Int): Int? =
        if (playWhenReady && !shuffle && repeat == Player.REPEAT_MODE_OFF && index in 0 until count - 1) {
            index + 1
        } else null
}
