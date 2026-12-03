package net.christopherrutherford.statocyst.relay

import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.TimeUnit

/**
 * Debug test stacks only (a `relay-dev.json` `resolve` entry is present). HttpsURLConnection cannot dial an override
 * address and still send the relay host as SNI, so this minimal HttpURLConnection runs the request through the pinned
 * OkHttp client instead, whose dns/port override keeps the URL host, Host header and SNI on the relay name.
 * Request bodies are buffered; only what the app's relay callers use is implemented.
 */
internal class RelayDevHttp(url: URL, private val client: OkHttpClient) : HttpURLConnection(url) {
    private val headers = LinkedHashMap<String, String>()
    private val body = ByteArrayOutputStream()
    private var response: Response? = null

    override fun setRequestProperty(key: String, value: String) { headers[key] = value }
    override fun addRequestProperty(key: String, value: String) { headers[key] = value }
    override fun getRequestProperty(key: String): String? = headers[key]
    override fun usingProxy() = false
    override fun connect() { exec() }
    override fun disconnect() { response?.close() }

    override fun getOutputStream(): OutputStream = body

    private fun exec(): Response {
        response?.let { return it }
        val builder = Request.Builder().url(url)
        headers.forEach { (k, v) -> builder.header(k, v) }
        val data = if (doOutput || method == "POST" || method == "PUT") body.toByteArray().toRequestBody(null) else null
        builder.method(method, data)
        val c = client.newBuilder()
            .connectTimeout(connectTimeout.toLong().takeIf { it > 0 } ?: 10_000, TimeUnit.MILLISECONDS)
            .readTimeout(readTimeout.toLong().takeIf { it > 0 } ?: 20_000, TimeUnit.MILLISECONDS)
            .build()
        return c.newCall(builder.build()).execute().also { response = it }
    }

    override fun getResponseCode(): Int = exec().code
    override fun getResponseMessage(): String = exec().message
    override fun getHeaderField(name: String?): String? = name?.let { exec().header(it) }
    override fun getHeaderFieldKey(n: Int): String? = exec().headers.let { if (n in 0 until it.size) it.name(n) else null }
    override fun getHeaderField(n: Int): String? = exec().headers.let { if (n in 0 until it.size) it.value(n) else null }
    override fun getInputStream(): InputStream {
        val r = exec()
        if (r.code >= 400) throw java.io.IOException("HTTP ${r.code}")
        return r.body?.byteStream() ?: ByteArrayInputStream(ByteArray(0))
    }
    override fun getErrorStream(): InputStream? = exec().takeIf { it.code >= 400 }?.body?.byteStream()
}
