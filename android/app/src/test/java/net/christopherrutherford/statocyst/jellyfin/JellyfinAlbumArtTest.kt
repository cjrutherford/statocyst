package net.christopherrutherford.statocyst.jellyfin

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class JellyfinAlbumArtTest {
    private fun album(id: String, name: String, artist: String, tag: String?) = JSONObject()
        .put("Id", id).put("Name", name).put("AlbumArtist", artist)
        .apply { if (tag != null) put("ImageTags", JSONObject().put("Primary", tag)) }

    private fun track(id: String, album: String, artist: String, albumId: String?, albumTag: String?, ownTag: String? = null) =
        JSONObject().put("Id", id).put("Album", album).put("AlbumArtist", artist).put("Artists", org.json.JSONArray().put(artist))
            .apply {
                if (albumId != null) put("AlbumId", albumId)
                if (albumTag != null) put("AlbumPrimaryImageTag", albumTag)
                if (ownTag != null) put("ImageTags", JSONObject().put("Primary", ownTag))
            }

    private val index = JellyfinAlbumArt(
        listOf(
            album("emotive", "eMotive", "A Perfect Circle", "t-emotive"),
            album("elephant", "Eat The Elephant", "A Perfect Circle", "t-elephant"),
        ),
    )

    @Test fun serverAlbumIdForAnotherAlbumIsReplacedByTheNamedAlbum() {
        val art = index.resolve(track("x", "Eat The Elephant", "A Perfect Circle", "emotive", "t-emotive"))
        assertEquals(JellyfinAlbumArt.Art("elephant", "t-elephant"), art)
    }

    @Test fun matchingServerAlbumIdIsKept() {
        val art = index.resolve(track("x", "eMotive", "A Perfect Circle", "emotive", "t-emotive"))
        assertEquals(JellyfinAlbumArt.Art("emotive", "t-emotive"), art)
    }

    @Test fun unknownAlbumFallsBackToTheTracksOwnIdAndOwnTag() {
        val art = index.resolve(track("trk", "Mer de Noms", "A Perfect Circle", "emotive", "t-emotive", ownTag = "own"))
        assertEquals(JellyfinAlbumArt.Art("trk", "own"), art)
    }

    @Test fun missingAlbumIdUsesOwnIdWithOwnTag() {
        val art = JellyfinAlbumArt(emptyList()).resolve(track("trk", "Solo", "Me", null, null, ownTag = "own"))
        assertEquals(JellyfinAlbumArt.Art("trk", "own"), art)
    }

    @Test fun withoutAlbumListingTheServerPairIsKept() {
        val art = JellyfinAlbumArt(emptyList()).resolve(track("trk", "A", "B", "alb", "tag"))
        assertEquals(JellyfinAlbumArt.Art("alb", "tag"), art)
    }

    @Test fun blankTagsCountAsMissing() {
        assertNull(JellyfinAlbumArt.clean("   "))
        assertEquals("X", JellyfinAlbumArt.clean(" X "))
    }
}
