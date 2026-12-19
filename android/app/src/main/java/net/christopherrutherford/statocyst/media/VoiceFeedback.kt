package net.christopherrutherford.statocyst.media

import androidx.media3.session.SessionError

/** Spoken/shown feedback for voice requests that matched nothing. */
object VoiceFeedback {
    /** What the user asked for, preferring the free-text query over the structured fields. */
    fun requestedOf(query: String, title: String, artist: String, album: String): String =
        listOf(query, title, artist, album).map { it.trim() }.firstOrNull { it.isNotEmpty() }.orEmpty()

    fun notFoundMessage(requested: String): String =
        if (requested.isBlank()) "Couldn't find anything to play in your library"
        else "Couldn't find \"${requested.trim()}\" in your library"

    /**
     * Non-fatal session error for a request that matched nothing. Media3 forwards it to legacy
     * controllers (Assistant, Android Auto) as an error code plus message that they read aloud,
     * while the session's playback state stays as it was.
     */
    fun noMatchError(requested: String): SessionError =
        SessionError(SessionError.ERROR_NOT_SUPPORTED, notFoundMessage(requested))
}

/** Thrown from onSetMediaItems so Media3 drops the request and leaves the current queue alone. */
class VoiceNoMatchException(message: String) : RuntimeException(message)
