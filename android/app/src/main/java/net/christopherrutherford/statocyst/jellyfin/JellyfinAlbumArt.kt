package net.christopherrutherford.statocyst.jellyfin

import org.json.JSONObject

/**
 * Picks the image item for a Jellyfin track. A server can report one `AlbumId` for every
 * track of an artist whose files sit in a flat folder, so a track from "Eat The Elephant"
 * showed the "eMotive" cover. The server's `AlbumId` is therefore only trusted when the
 * album it names matches the track's own album; otherwise the album is looked up by name
 * among the server's MusicAlbum items, and as a last resort the track's own image is used
 * (its own id paired with its own tag, never another item's).
 */
class JellyfinAlbumArt(albums: List<JSONObject>) {
    /** Image item id and the tag that belongs to that same item. */
    data class Art(val itemId: String, val tag: String?)

    private class Album(val id: String, val name: String, val artist: String, val tag: String?)

    private val byId = HashMap<String, Album>()
    private val byNameAndArtist = HashMap<String, MutableList<Album>>()
    private val byName = HashMap<String, MutableList<Album>>()

    init {
        for (a in albums) {
            val id = a.optString("Id")
            val name = norm(a.optString("Name"))
            if (id.isEmpty() || name.isEmpty()) continue
            val artist = norm(a.optString("AlbumArtist").ifEmpty { a.optJSONArray("AlbumArtists")?.optJSONObject(0)?.optString("Name").orEmpty() })
            val album = Album(id, name, artist, a.optJSONObject("ImageTags")?.optString("Primary")?.takeIf { it.isNotEmpty() })
            byId[id] = album
            byNameAndArtist.getOrPut("$name|$artist") { mutableListOf() }.add(album)
            byName.getOrPut(name) { mutableListOf() }.add(album)
        }
    }

    fun resolve(item: JSONObject): Art {
        val own = Art(item.optString("Id"), item.optJSONObject("ImageTags")?.optString("Primary")?.takeIf { it.isNotEmpty() })
        val album = norm(item.optString("Album"))
        val serverId = item.optString("AlbumId").takeIf { it.isNotEmpty() }
        val serverTag = item.optString("AlbumPrimaryImageTag").takeIf { it.isNotEmpty() }
        if (byId.isEmpty()) {
            // No album listing to check against: keep the server's pairing, else the track's own.
            return if (serverId != null) Art(serverId, serverTag) else own
        }
        if (album.isEmpty()) return if (serverId != null) Art(serverId, serverTag) else own
        val claimed = serverId?.let { byId[it] }
        if (claimed != null && claimed.name == album) return Art(claimed.id, claimed.tag ?: serverTag)
        val artist = norm(
            item.optString("AlbumArtist").ifEmpty { item.optJSONArray("Artists")?.optString(0).orEmpty() },
        )
        val exact = byNameAndArtist["$album|$artist"]?.firstOrNull()
        if (exact != null) return Art(exact.id, exact.tag)
        val sameName = byName[album]
        if (sameName != null && sameName.size == 1) return Art(sameName[0].id, sameName[0].tag)
        return own
    }

    companion object {
        fun norm(s: String?): String =
            s.orEmpty().trim().lowercase().replace(Regex("[^\\p{L}\\p{N}]+"), " ").trim()

        /** A blank artist or album tag counts as missing. */
        fun clean(s: String?): String? = s?.trim()?.takeIf { it.isNotEmpty() && it != "null" }
    }
}
