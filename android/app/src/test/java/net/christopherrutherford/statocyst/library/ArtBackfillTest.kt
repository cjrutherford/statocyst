package net.christopherrutherford.statocyst.library

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ArtBackfillTest {
    @Test
    fun pickCoverPrefersCoverOverFolderAndIgnoresOtherFiles() {
        assertEquals("Cover.JPG", FolderArt.pick(listOf("01.mp3", "folder.png", "Cover.JPG")))
        assertNull(FolderArt.pick(listOf("01.mp3", "notes.txt", "photo.jpg")))
    }

    @Test
    fun localMusicWithoutArtNeedsBackfillOnce() {
        assertTrue(ArtBackfill.needsBackfill("local", "music", null, false))
        assertTrue(ArtBackfill.needsBackfill("local", "music", "", false))
        assertFalse(ArtBackfill.needsBackfill("local", "music", null, true))
    }

    @Test
    fun trackWithExistingArtOrOtherSourcesIsSkipped() {
        assertFalse(ArtBackfill.needsBackfill("local", "music", "/a.jpg", false) { true })
        assertTrue(ArtBackfill.needsBackfill("local", "music", "/a.jpg", false) { false })
        assertFalse(ArtBackfill.needsBackfill("jellyfin", "music", null, false))
        assertFalse(ArtBackfill.needsBackfill("local", "podcast", null, false))
    }

    @Test
    fun parentDocumentIdWalksUpOneFolder() {
        assertEquals("primary:Music/Album", ArtBackfill.parentDocumentId("primary:Music/Album/01.mp3"))
        assertNull(ArtBackfill.parentDocumentId("primary:01.mp3"))
    }
}
