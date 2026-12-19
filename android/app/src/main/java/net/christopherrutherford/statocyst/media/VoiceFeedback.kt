package net.christopherrutherford.statocyst.media

/** Spoken/shown feedback for voice requests that matched nothing. */
object VoiceFeedback {
    /** What the user asked for, preferring the free-text query over the structured fields. */
    fun requestedOf(query: String, title: String, artist: String, album: String): String =
        listOf(query, title, artist, album).map { it.trim() }.firstOrNull { it.isNotEmpty() }.orEmpty()

    fun notFoundMessage(requested: String): String =
        if (requested.isBlank()) "Couldn't find anything to play in your library"
        else "Couldn't find \"${requested.trim()}\" in your library"
}
