package net.christopherrutherford.statocyst.relay

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.security.MessageDigest
import java.security.cert.X509Certificate
import java.util.Timer
import java.util.TimerTask
import javax.net.ssl.SSLSocket

/**
 * Pairing through the signed-in Statocyst account (OT mode of `statocyst-pair/1`). Mirrors
 * apps/desktop-electron/src/main/relay/ot-pairing.ts.
 *
 * The relay is untrusted, so no access token is used. The REFRESH token is spent at OT for a short-lived pairing assertion bound to
 * the TLS exporter of this very session; the plugin compares that binding with its own exporter value.
 */
object OtPairing {
    const val CLIENT_ID = "statocyst"
    const val PAIRING_GRANT = "urn:statocyst:params:oauth:grant-type:pairing"
    const val DEFAULT_OAUTH_BASE = "https://optimistic-tanuki.com/api/oauth"

    /** A pairing failure that still carries the rotated refresh token when the OT grant had already succeeded. */
    class OtPairException(val error: RelayError, val refreshToken: String?) : Exception(error.message)

    class Grant(val pairingAssertion: String, val refreshToken: String)

    /** Result of an OT pairing: the enrolled device and the rotated refresh token. */
    class Outcome(val enrolled: Enrolled, val refreshToken: String)

    /** POSTs a urlencoded form; returns the status and body. Injectable so the grant is testable without a network. */
    fun interface FormPost { fun post(url: String, body: String): Pair<Int, String> }

    private val httpPost = FormPost { url, body ->
        val conn = URL(url).openConnection() as HttpURLConnection
        try {
            conn.requestMethod = "POST"
            conn.connectTimeout = 10_000
            conn.readTimeout = 15_000
            conn.doOutput = true
            conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded")
            conn.setRequestProperty("Accept", "application/json")
            conn.outputStream.use { it.write(body.toByteArray()) }
            val status = conn.responseCode
            val stream = if (status in 200..299) conn.inputStream else conn.errorStream
            status to (stream?.use { String(it.readBytes(), Charsets.UTF_8) } ?: "")
        } finally {
            conn.disconnect()
        }
    }

    private fun enc(v: String) = URLEncoder.encode(v, "UTF-8")

    /** The urlencoded body of the pairing grant (OT slice B2). `channelBindingB64` is base64url of the 32 byte exporter value. */
    fun grantBody(refreshToken: String, connectorId: String, channelBindingB64: String): String =
        listOf(
            "grant_type" to PAIRING_GRANT,
            "refresh_token" to refreshToken,
            "client_id" to CLIENT_ID,
            "connector_id" to connectorId,
            "channel_binding" to channelBindingB64,
        ).joinToString("&") { (k, v) -> "${enc(k)}=${enc(v)}" }

    fun base64Url(bytes: ByteArray): String = java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)

    /** Parses the grant response. Throws [RelayError] `ot_grant_failed` or `ot_unavailable`. */
    fun parseGrant(status: Int, body: String): Grant {
        if (status >= 500) throw RelayError("ot_unavailable", "The Statocyst account service had a problem.")
        val json = try { JSONObject(body) } catch (_: Exception) { JSONObject() }
        val assertion = json.optString("pairing_assertion")
        val refresh = json.optString("refresh_token")
        if (status !in 200..299 || assertion.isEmpty() || refresh.isEmpty()) {
            throw RelayError("ot_grant_failed", "The Statocyst account service refused to authorise this pairing.")
        }
        return Grant(assertion, refresh)
    }

    fun requestGrant(oauthBase: String, refreshToken: String, connectorId: String, channelBindingB64: String, post: FormPost = httpPost): Grant {
        val (status, body) = try {
            post.post("$oauthBase/token", grantBody(refreshToken, connectorId, channelBindingB64))
        } catch (_: java.io.IOException) {
            throw RelayError("ot_unavailable", "The Statocyst account service could not be reached.")
        }
        return parseGrant(status, body)
    }

    /**
     * Pairs over an established TLS session. Blocking. Throws [OtPairException].
     * @param expectPin abort, before the refresh token is spent, when the relay presents a different identity than one already trusted
     */
    fun pair(
        host: String, connectorId: String, refreshToken: String, deviceName: String, key: Enrollee, dev: RelayDev,
        oauthBase: String, expectPin: ByteArray?, post: FormPost = httpPost, timeoutMs: Long = RelayPairing.TIMEOUT_MS,
    ): Outcome {
        var rotated: String? = null
        var socket: SSLSocket? = null
        val timer = Timer("relay-pair-ot-timeout", true)
        val timedOut = java.util.concurrent.atomic.AtomicBoolean(false)
        try {
            timer.schedule(object : TimerTask() {
                override fun run() { timedOut.set(true); try { socket?.close() } catch (_: Exception) {} }
            }, timeoutMs)
            val s = RelayPairing.connect(host, dev, timeoutMs.toInt()).also { socket = it }
            val leaf = s.session.peerCertificates[0] as X509Certificate
            val pin = RelayTls.spkiSha256(leaf)
            if (expectPin != null && !MessageDigest.isEqual(expectPin, pin)) {
                throw RelayError("pin_mismatch", "The relay identity does not match the one this device trusts.")
            }
            val grant = requestGrant(oauthBase, refreshToken, connectorId, base64Url(RelayPairing.channelBinding(s)), post)
            rotated = grant.refreshToken
            RelayFraming.write(s.outputStream, OtWire.encodeAuth(grant.pairingAssertion, RelayPairing.enrolmentJson(key, deviceName)))
            // The assertion authenticates the session end to end, so the identity enrolled is the key behind this certificate.
            return Outcome(RelayPairing.readEnrolment(s.inputStream, key, pin, otMode = true), grant.refreshToken)
        } catch (e: Throwable) {
            android.util.Log.w("OtPairing", "pairing failed", e)
            val failure = if (timedOut.get()) RelayError("timeout", "Pairing took too long.") else RelayPairing.mapError(e)
            throw OtPairException(failure, rotated)
        } finally {
            timer.cancel()
            try { socket?.close() } catch (_: Exception) {}
        }
    }
}

/**
 * OT-mode wire framing of `statocyst-pair/1` (statocyst-relay-plugin PROTOCOL.md section 9).
 * Request (max 16 KiB): `10 | JSON {"assertion","name","csr"}`. Reply `06|JSON` or `07|JSON`; an old plugin answers `04|03`.
 */
object OtWire {
    const val OT_REQUEST = 0x10
    const val MAX_REQUEST = 16 * 1024

    /** [enrolmentJson] is the `{"name","csr"}` body shared with CPace message 5. */
    fun encodeAuth(assertion: String, enrolmentJson: ByteArray): ByteArray {
        val enrol = JSONObject(String(enrolmentJson, Charsets.UTF_8))
        val body = JSONObject().put("assertion", assertion).put("name", enrol.getString("name")).put("csr", enrol.getString("csr"))
            .toString().toByteArray(Charsets.UTF_8)
        if (body.size + 1 > MAX_REQUEST) throw RelayError("protocol_error", "The pairing request is too large.")
        return byteArrayOf(OT_REQUEST.toByte()) + body
    }
}
