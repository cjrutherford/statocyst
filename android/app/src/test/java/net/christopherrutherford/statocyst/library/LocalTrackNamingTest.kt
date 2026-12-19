package net.christopherrutherford.statocyst.library

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LocalTrackNamingTest {
    @Test
    fun stripsTrackNumberSeparatorsAndExtension() {
        val guess = LocalTrackNaming.guess("04-abyssal-pulse.wav")
        assertEquals("Abyssal Pulse", guess.title)
        assertEquals(4, guess.trackNo)
    }

    @Test
    fun handlesDotUnderscoreAndSpacedSeparators() {
        assertEquals(LocalTrackNaming.Guess("Eat The Elephant", 12), LocalTrackNaming.guess("12. Eat the Elephant.mp3"))
        assertEquals(LocalTrackNaming.Guess("Deep Sea", 3), LocalTrackNaming.guess("3_deep_sea.flac"))
        assertEquals(LocalTrackNaming.Guess("Night Drive", 7), LocalTrackNaming.guess("07 - NIGHT DRIVE.ogg"))
    }

    @Test
    fun keepsNamesWithoutANumberPrefix() {
        val guess = LocalTrackNaming.guess("moon_river.mp3")
        assertEquals("Moon River", guess.title)
        assertNull(guess.trackNo)
    }

    @Test
    fun aNumberOnlyNameStaysATitle() {
        val guess = LocalTrackNaming.guess("1999.mp3")
        assertEquals("1999", guess.title)
        assertNull(guess.trackNo)
    }

    @Test
    fun picksFolderArtCaseInsensitivelyByPriority() {
        assertEquals("Cover.JPG", FolderArt.pick(listOf("a.mp3", "Cover.JPG", "folder.png")))
        assertEquals("folder.png", FolderArt.pick(listOf("front.jpg", "folder.png")))
        assertNull(FolderArt.pick(listOf("a.mp3", "photo.jpg", "cover.gif", "cover")))
    }

    @Test
    fun sniffsPngAndDefaultsToJpg() {
        assertEquals("png", FolderArt.extensionOf(byteArrayOf(0x89.toByte(), 'P'.code.toByte(), 'N'.code.toByte(), 'G'.code.toByte(), 1)))
        assertEquals("jpg", FolderArt.extensionOf(byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0, 0)))
    }
}
