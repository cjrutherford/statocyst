package net.christopherrutherford.statocyst.media

import androidx.media3.common.C
import androidx.media3.common.ForwardingPlayer
import androidx.media3.common.Player

/** Pure rules for Previous/Next so they can be tested without a player. */
object QueueNavigation {
    /** Position past which Previous restarts the track instead of stepping back. */
    const val RESTART_THRESHOLD_MS = 3_000L

    /**
     * Repeat mode to use when stepping to the adjacent item. Repeat-one only means
     * "when a track ends, play it again"; an explicit Previous/Next still moves on,
     * wrapping at the ends like repeat-all.
     */
    fun navigationRepeatMode(repeatMode: Int): Int =
        if (repeatMode == Player.REPEAT_MODE_ONE) Player.REPEAT_MODE_ALL else repeatMode

    fun shouldRestart(positionMs: Long, hasPrevious: Boolean): Boolean =
        !hasPrevious || positionMs > RESTART_THRESHOLD_MS
}

/**
 * Wraps the session player so Previous/Next go to the adjacent queue item in
 * repeat-one too. ExoPlayer already ignores repeat-one for navigation, but the
 * service/controller pair reported the commands as unavailable at the queue
 * ends and restarted the same track instead.
 */
class NavigationPlayer(player: Player) : ForwardingPlayer(player) {
    private fun navMode() = QueueNavigation.navigationRepeatMode(repeatMode)

    private fun previousIndex(): Int =
        if (currentTimeline.isEmpty) C.INDEX_UNSET
        else currentTimeline.getPreviousWindowIndex(currentMediaItemIndex, navMode(), shuffleModeEnabled)

    private fun nextIndex(): Int =
        if (currentTimeline.isEmpty) C.INDEX_UNSET
        else currentTimeline.getNextWindowIndex(currentMediaItemIndex, navMode(), shuffleModeEnabled)

    override fun hasPreviousMediaItem(): Boolean = previousIndex() != C.INDEX_UNSET
    override fun hasNextMediaItem(): Boolean = nextIndex() != C.INDEX_UNSET

    override fun seekToPreviousMediaItem() {
        val index = previousIndex()
        if (index != C.INDEX_UNSET) seekTo(index, C.TIME_UNSET)
    }

    override fun seekToNextMediaItem() {
        val index = nextIndex()
        if (index != C.INDEX_UNSET) seekTo(index, C.TIME_UNSET)
    }

    override fun seekToPrevious() {
        if (QueueNavigation.shouldRestart(currentPosition, hasPreviousMediaItem())) seekTo(0)
        else seekToPreviousMediaItem()
    }

    override fun seekToNext() = seekToNextMediaItem()

    override fun getAvailableCommands(): Player.Commands {
        val base = super.getAvailableCommands()
        val builder = base.buildUpon()
        if (mediaItemCount > 1 && repeatMode == Player.REPEAT_MODE_ONE) {
            builder.addAll(
                Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM,
                Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM,
                Player.COMMAND_SEEK_TO_PREVIOUS,
                Player.COMMAND_SEEK_TO_NEXT,
            )
        }
        return builder.build()
    }

    override fun isCommandAvailable(command: Int): Boolean = availableCommands.contains(command)
}
