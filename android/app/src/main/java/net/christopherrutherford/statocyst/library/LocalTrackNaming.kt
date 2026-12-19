package net.christopherrutherford.statocyst.library

/** Title and track number guessed from a file name, for files without tags. */
object LocalTrackNaming {
    data class Guess(val title: String, val trackNo: Int?)

    // "04-abyssal-pulse", "04. Abyssal Pulse", "4_abyssal_pulse", "04 - Abyssal Pulse".
    private val LEADING_NUMBER = Regex("^\\s*(\\d{1,3})\\s*[-_.)\\s]+\\s*(?=\\S)")

    fun guess(fileName: String): Guess {
        val dot = fileName.lastIndexOf('.')
        var base = if (dot > 0) fileName.substring(0, dot) else fileName
        var trackNo: Int? = null
        val match = LEADING_NUMBER.find(base)
        if (match != null) {
            trackNo = match.groupValues[1].toIntOrNull()
            base = base.substring(match.range.last + 1)
        }
        val title = base
            .replace('_', ' ')
            .replace('-', ' ')
            .trim()
            .split(Regex("\\s+"))
            .filter { it.isNotEmpty() }
            .joinToString(" ") { word -> word.substring(0, 1).uppercase() + word.substring(1).lowercase() }
        return if (title.isEmpty()) Guess(fileName.substringBeforeLast('.', fileName), null) else Guess(title, trackNo)
    }
}

/** Picks the cover image that sits next to a folder of audio files. */
object FolderArt {
    private val STEMS = listOf("cover", "folder", "front", "albumart", "album")
    private val EXTENSIONS = setOf("jpg", "jpeg", "png")

    /** The best matching name (original casing) among [names], or null. */
    fun pick(names: List<String>): String? {
        var best: String? = null
        var bestRank = Int.MAX_VALUE
        for (name in names) {
            val dot = name.lastIndexOf('.')
            if (dot <= 0) continue
            if (name.substring(dot + 1).lowercase() !in EXTENSIONS) continue
            val rank = STEMS.indexOf(name.substring(0, dot).lowercase())
            if (rank in 0 until bestRank) {
                best = name
                bestRank = rank
            }
        }
        return best
    }

    /** File extension for image bytes, sniffed from the magic number. */
    fun extensionOf(bytes: ByteArray): String =
        if (bytes.size > 4 && bytes[0] == 0x89.toByte() && bytes[1] == 'P'.code.toByte()) "png" else "jpg"
}

/** Pure decisions for filling in cover art on tracks imported before art was saved. */
object ArtBackfill {
    /**
     * A local music track needs a backfill pass when it has no artwork (or its art file went
     * missing) and has not been tried before. [artExists] reports whether a stored art path is
     * still on disk.
     */
    fun needsBackfill(
        sourceKind: String,
        mediaKind: String,
        artworkPath: String?,
        alreadyTried: Boolean,
        artExists: (String) -> Boolean = { true },
    ): Boolean {
        if (alreadyTried || sourceKind != "local" || mediaKind != "music") return false
        return artworkPath.isNullOrBlank() || !artExists(artworkPath)
    }

    /** Parent document id of a SAF document id like `primary:Music/Album/01.mp3`, or null at the root. */
    fun parentDocumentId(documentId: String): String? =
        documentId.substringBeforeLast('/', "").takeIf { it.isNotEmpty() }
}
