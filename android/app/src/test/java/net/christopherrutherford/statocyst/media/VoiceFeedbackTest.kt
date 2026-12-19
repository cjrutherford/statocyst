package net.christopherrutherford.statocyst.media

import org.junit.Assert.assertEquals
import org.junit.Test

class VoiceFeedbackTest {
    @Test
    fun messageQuotesTheRequest() {
        assertEquals("Couldn't find \"zzqq\" in your library", VoiceFeedback.notFoundMessage(" zzqq "))
    }

    @Test
    fun blankRequestHasAGenericMessage() {
        assertEquals("Couldn't find anything to play in your library", VoiceFeedback.notFoundMessage(""))
    }

    @Test
    fun requestPrefersQueryThenFields() {
        assertEquals("abc", VoiceFeedback.requestedOf("abc", "t", "a", "b"))
        assertEquals("song", VoiceFeedback.requestedOf("", " song ", "a", ""))
        assertEquals("", VoiceFeedback.requestedOf("", "", "", ""))
    }
}
