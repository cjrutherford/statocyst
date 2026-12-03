package net.christopherrutherford.statocyst.relay

import android.content.Context
import net.christopherrutherford.statocyst.jellyfin.JellyfinSessions
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URI
import java.net.URLEncoder

/**
 * Sender side of relay song sharing: calls the plugin's /StatocystRelay/Shares API over the pinned relay connection.
 * Results are `{ok:true,value}` or `{ok:false,error:{code,message}}` (the desktop bridge's RelayResult), never exceptions.
 * Everything except [execute] is pure so it can be unit tested on the JVM.
 */
object RelayShares {
    private val ITEM_ID = Regex("^[0-9a-zA-Z-]{1,64}$")
    private val SHARE_ID = Regex("^[0-9a-zA-Z_-]{1,128}$")
    private val STATUSES = setOf("active", "played", "expired")
    private const val TIMEOUT_MS = 20_000
    private const val MAX_BODY = 2 * 1024 * 1024

    private val MESSAGES = mapOf(
        "not_paired" to "This device is not paired with a relay.",
        "not_relay_server" to "This server is not reached through the paired relay.",
        "missing_token" to "Sign in to the Jellyfin server again.",
        "forbidden" to "The server did not allow this action.",
        "sharing_disabled" to "The server admin has turned sharing off.",
        "rate_limited" to "Too many share links were created. Try again later.",
        "jellyfin_unavailable" to "The Jellyfin server is not responding.",
        "not_found" to "That share link no longer exists.",
        "bad_request" to "The relay rejected the request.",
        "protocol_error" to "The relay sent an unexpected response.",
        "timeout" to "The relay took too long to answer.",
        "unreachable" to "The relay could not be reached.",
    )
    private val PLUGIN_CODES = setOf("missing_token", "forbidden", "sharing_disabled", "bad_request", "rate_limited", "jellyfin_unavailable")

    fun failure(code: String, message: String? = null): JSONObject =
        JSONObject().put("ok", false).put("error", JSONObject().put("code", code).put("message", message ?: MESSAGES[code] ?: "The share request failed."))

    private fun success(value: Any?): JSONObject = JSONObject().put("ok", true).put("value", value ?: JSONObject.NULL)

    /** `https://host[:port]` of [serverUrl] when it is an https URL on the paired relay host, else null. */
    fun relayBase(relayHost: String?, serverUrl: String?): String? {
        if (!RelayRouting.matches(relayHost, serverUrl)) return null
        return try {
            val u = URI(serverUrl!!)
            "https://" + u.host + (if (u.port == -1) "" else ":" + u.port)
        } catch (_: Exception) {
            null
        }
    }

    fun createBody(itemId: String?, expiresInHours: Int?): String? {
        if (itemId == null || !ITEM_ID.matches(itemId)) return null
        if (expiresInHours != null && expiresInHours !in 1..720) return null
        val body = JSONObject().put("itemId", itemId)
        if (expiresInHours != null) body.put("expiresInHours", expiresInHours)
        return body.toString()
    }

    fun validShareId(id: String?): Boolean = id != null && SHARE_ID.matches(id)

    /** Maps a non-success plugin response to a result. Never echoes the response body. */
    fun httpError(status: Int, body: String?): JSONObject {
        val code = try { JSONObject(body ?: "").optString("error", "") } catch (_: Exception) { "" }
        return failure(
            when {
                code in PLUGIN_CODES -> code
                status == 401 -> "missing_token"
                status == 403 -> "forbidden"
                status == 404 -> "not_found"
                status == 400 -> "bad_request"
                status == 429 -> "rate_limited"
                status == 502 -> "jellyfin_unavailable"
                else -> "protocol_error"
            },
        )
    }

    private fun str(o: JSONObject, key: String): String? {
        val v = o.opt(key)
        return if (v is String && v.isNotEmpty() && v.length < 2048) v else null
    }

    /** Strictly parses a 201 create response, or returns a protocol_error result. */
    fun parseCreate(body: String?): JSONObject {
        try {
            val o = JSONObject(body ?: return failure("protocol_error"))
            val id = str(o, "id") ?: return failure("protocol_error")
            val url = str(o, "url") ?: return failure("protocol_error")
            val expires = str(o, "expiresAt") ?: return failure("protocol_error")
            if (!URI(url).scheme.equals("https", true)) return failure("protocol_error")
            return success(JSONObject().put("id", id).put("url", url).put("expiresAt", expires))
        } catch (_: Exception) {
            return failure("protocol_error")
        }
    }

    /** Strictly parses a 200 list response, or returns a protocol_error result. */
    fun parseList(body: String?): JSONObject {
        try {
            val arr = JSONArray(body ?: return failure("protocol_error"))
            if (arr.length() > 5000) return failure("protocol_error")
            val out = JSONArray()
            for (i in 0 until arr.length()) {
                val r = arr.optJSONObject(i) ?: return failure("protocol_error")
                val status = str(r, "status")
                val consumed = r.opt("consumedAt")
                // The plugin sends null for a missing title or artist.
                val title = r.opt("title").let { if (it == null || it == JSONObject.NULL) "" else it }
                val artist = r.opt("artist").let { if (it == null || it == JSONObject.NULL) "" else it }
                if (status == null || status !in STATUSES || title !is String || artist !is String) return failure("protocol_error")
                if (!(consumed == null || consumed == JSONObject.NULL || (consumed is String && consumed.isNotEmpty()))) return failure("protocol_error")
                out.put(
                    JSONObject()
                        .put("id", str(r, "id") ?: return failure("protocol_error"))
                        .put("itemId", str(r, "itemId") ?: return failure("protocol_error"))
                        .put("title", title)
                        .put("artist", artist)
                        .put("createdAt", str(r, "createdAt") ?: return failure("protocol_error"))
                        .put("expiresAt", str(r, "expiresAt") ?: return failure("protocol_error"))
                        .put("consumedAt", if (consumed is String) consumed else JSONObject.NULL)
                        .put("status", status),
                )
            }
            return success(out)
        } catch (_: Exception) {
            return failure("protocol_error")
        }
    }

    /** Interprets a finished plugin response for [op] (`create`, `list` or `delete`). Pure. */
    fun interpret(op: String, status: Int, body: String?): JSONObject = when (op) {
        "create" -> if (status == 201) parseCreate(body) else httpError(status, body)
        "list" -> if (status == 200) parseList(body) else httpError(status, body)
        else -> if (status == 204) success(null) else httpError(status, body)
    }

    /** Maps a transport exception to a result: a pinned-connection failure keeps its code, everything else is unreachable. */
    fun transportError(e: Throwable): JSONObject = when (e) {
        is RelayError -> failure(e.code, e.message ?: "")
        is SocketTimeoutException -> failure("timeout")
        else -> failure(if (e.cause is RelayError) (e.cause as RelayError).code else "unreachable")
    }

    /** Runs one share call. Blocking: call off the main thread. */
    fun execute(
        context: Context,
        op: String,
        serverId: String?,
        itemId: String? = null,
        expiresInHours: Int? = null,
        shareId: String? = null,
    ): JSONObject {
        var body: String? = null
        var suffix = ""
        when (op) {
            "create" -> body = createBody(itemId, expiresInHours) ?: return failure("bad_request")
            "delete" -> {
                if (!validShareId(shareId)) return failure("bad_request")
                suffix = "/" + URLEncoder.encode(shareId, "UTF-8")
            }
        }
        val host = RelayService.config()?.host ?: return failure("not_paired")
        val session = JellyfinSessions.get(context, serverId) ?: return failure("missing_token")
        val base = relayBase(host, session.url) ?: return failure("not_relay_server")
        return try {
            val conn = RelayRouting.open("$base/StatocystRelay/Shares$suffix")
            try {
                conn.requestMethod = when (op) { "create" -> "POST"; "delete" -> "DELETE"; else -> "GET" }
                conn.connectTimeout = TIMEOUT_MS
                conn.readTimeout = TIMEOUT_MS
                conn.instanceFollowRedirects = false
                conn.setRequestProperty("X-Emby-Token", session.token)
                conn.setRequestProperty("Accept", "application/json")
                if (body != null) {
                    conn.doOutput = true
                    conn.setRequestProperty("Content-Type", "application/json")
                    conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
                }
                val status = conn.responseCode
                val stream = if (status >= 400) conn.errorStream else conn.inputStream
                interpret(op, status, stream?.use { readCapped(it) })
            } finally {
                conn.disconnect()
            }
        } catch (e: Exception) {
            transportError(e)
        }
    }

    private fun readCapped(input: java.io.InputStream): String {
        val out = java.io.ByteArrayOutputStream()
        val buf = ByteArray(8192)
        while (true) {
            val n = input.read(buf)
            if (n < 0) break
            if (out.size() + n > MAX_BODY) throw IOException("response too large")
            out.write(buf, 0, n)
        }
        return out.toString("UTF-8")
    }
}
