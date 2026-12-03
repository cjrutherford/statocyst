package net.christopherrutherford.statocyst.relay

import java.io.InputStream
import java.io.OutputStream
import java.security.MessageDigest

/** Pairing message framing: `u32 big-endian length | payload` (PROTOCOL.md section 3). */
object RelayFraming {
    /** Limit for messages 1 to 4; messages 5 to 7 may reach [MAX_ENROLL_FRAME]. */
    const val MAX_HANDSHAKE_FRAME = 256
    const val MAX_ENROLL_FRAME = 16384

    class FrameException(message: String) : Exception(message)

    fun encode(payload: ByteArray): ByteArray {
        if (payload.isEmpty() || payload.size > MAX_ENROLL_FRAME) throw FrameException("frame payload of ${payload.size} bytes is out of range")
        val n = payload.size
        return byteArrayOf((n ushr 24).toByte(), (n ushr 16).toByte(), (n ushr 8).toByte(), n.toByte()) + payload
    }

    /** Length of the next frame from a 4-byte header, validated against 1..[max]. */
    fun checkedLength(header: ByteArray, max: Int): Int {
        val n = ((header[0].toLong() and 0xff) shl 24) or ((header[1].toLong() and 0xff) shl 16) or
            ((header[2].toLong() and 0xff) shl 8) or (header[3].toLong() and 0xff)
        if (n < 1 || n > max) throw FrameException("frame length $n is outside 1..$max")
        return n.toInt()
    }

    private fun readFully(input: InputStream, n: Int): ByteArray {
        val buf = ByteArray(n)
        var off = 0
        while (off < n) {
            val r = input.read(buf, off, n - off)
            if (r < 0) throw FrameException("The connection closed")
            off += r
        }
        return buf
    }

    /** Reads one whole frame; the length is rejected before any payload byte is awaited or allocated. */
    fun read(input: InputStream, max: Int = MAX_HANDSHAKE_FRAME): ByteArray {
        val n = checkedLength(readFully(input, 4), max)
        return readFully(input, n)
    }

    fun write(output: OutputStream, payload: ByteArray) {
        output.write(encode(payload))
        output.flush()
    }
}

object RelayCodes {
    private val CROCKFORD = Regex("^[0-9A-HJKMNP-TV-Z]{10}$")
    private val LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
    private val HOST = Regex("^$LABEL(?:\\.$LABEL)+$")

    /** Upper-cases, drops `-` and spaces, maps O to 0 and I/L to 1; returns lookup (4) and secret (6). */
    fun normalizePairingCode(input: String?): Pair<String, String> {
        val n = (input ?: "").uppercase().replace(Regex("[-\\s]"), "").replace('O', '0').replace('I', '1').replace('L', '1')
        if (!CROCKFORD.matches(n)) throw RelayError("invalid_input", "The pairing code is 10 characters, like K7QD-M2X9PW.")
        return n.substring(0, 4) to n.substring(4)
    }

    /** Accepts `host` and `https://host/`; rejects IP literals, ports and paths. */
    fun normalizeRelayHost(input: String?): String {
        val host = (input ?: "").trim().lowercase().removePrefix("https://").trimEnd('/')
        if (host.length > 253 || !HOST.matches(host) || Regex("^[0-9.]+$").matches(host)) {
            throw RelayError("invalid_input", "Enter the relay hostname, like abcde12345.tunnel.example.net.")
        }
        return host
    }

    fun sidFor(lookup: String): ByteArray =
        MessageDigest.getInstance("SHA-256").digest("statocyst-relay/pair/sid/v1".toByteArray() + lookup.toByteArray()).copyOf(16)
}

/** Base64 without java.util.Base64 (API 26) or android.util.Base64 (not available in JVM unit tests). */
object B64 {
    private const val ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"

    fun encode(data: ByteArray): String {
        val sb = StringBuilder((data.size + 2) / 3 * 4)
        var i = 0
        while (i < data.size) {
            val b0 = data[i].toInt() and 0xff
            val b1 = if (i + 1 < data.size) data[i + 1].toInt() and 0xff else 0
            val b2 = if (i + 2 < data.size) data[i + 2].toInt() and 0xff else 0
            sb.append(ALPHABET[b0 shr 2]).append(ALPHABET[((b0 and 3) shl 4) or (b1 shr 4)])
            sb.append(if (i + 1 < data.size) ALPHABET[((b1 and 15) shl 2) or (b2 shr 6)] else '=')
            sb.append(if (i + 2 < data.size) ALPHABET[b2 and 63] else '=')
            i += 3
        }
        return sb.toString()
    }

    /** Strict standard-alphabet decode; throws IllegalArgumentException on anything else. */
    fun decode(text: String): ByteArray {
        val s = text.trimEnd('=')
        if (text.length % 4 != 0 || text.length - s.length > 2) throw IllegalArgumentException("bad base64")
        val out = java.io.ByteArrayOutputStream()
        var acc = 0
        var bits = 0
        for (c in s) {
            val v = ALPHABET.indexOf(c)
            if (v < 0) throw IllegalArgumentException("bad base64")
            acc = (acc shl 6) or v
            bits += 6
            if (bits >= 8) { bits -= 8; out.write((acc shr bits) and 0xff) }
        }
        return out.toByteArray()
    }
}
