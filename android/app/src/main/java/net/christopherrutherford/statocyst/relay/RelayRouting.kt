package net.christopherrutherford.statocyst.relay

import android.net.Uri
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.TransferListener
import androidx.media3.datasource.okhttp.OkHttpDataSource
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import javax.net.ssl.HttpsURLConnection

/**
 * The single place that decides whether a request goes over a paired relay's pinned mTLS or the normal path.
 * Only https URLs whose host equals a paired relay host are routed, each over that host's own identity; every other URL is untouched, so the
 * client certificate cannot reach another host. Never installs a global default (HttpsURLConnection.setDefault*).
 */
object RelayRouting {
    /** True when [url] is https and addresses [relayHost]. Pure, for tests. */
    fun matches(relayHost: String?, url: String?): Boolean {
        if (relayHost.isNullOrEmpty() || url.isNullOrEmpty()) return false
        return try {
            val u = URI(url)
            u.scheme.equals("https", true) && u.host.equals(relayHost, true)
        } catch (_: Exception) {
            false
        }
    }

    /** The paired host (from [paired]) that [url] addresses over https, or null. Pure, for tests. */
    fun selectHost(paired: Collection<String>, url: String?): String? = paired.firstOrNull { matches(it, url) }

    /** The pinned config for the paired relay host [url] addresses, or null (not https, or no identity for that host). */
    fun configFor(url: String?): RelayTls.Config? {
        val cfg = RelayService.configForUrl(url) ?: return null
        return if (matches(cfg.host, url)) cfg else null
    }

    /** Opens [url]; relay-host URLs get the pinned mTLS socket factory and verifier. */
    fun open(url: String): HttpURLConnection {
        val cfg = configFor(url) ?: return URL(url).openConnection() as HttpURLConnection
        val override = cfg.dev.target(cfg.host)
        if (override != null) {
            // Debug test stacks only: see RelayDevHttp.
            return RelayDevHttp(URL(url), cfg.okHttp)
        }
        val conn = URL(url).openConnection() as HttpsURLConnection
        conn.sslSocketFactory = cfg.socketFactory
        conn.hostnameVerifier = cfg.verifier
        return conn
    }

    /** HTTP data source for Media3: OkHttp over the pinned transport for the relay host, DefaultHttpDataSource for everything else. */
    @UnstableApi
    fun httpDataSourceFactory(): DataSource.Factory = DataSource.Factory {
        Routing(
            DefaultHttpDataSource.Factory().setAllowCrossProtocolRedirects(false).createDataSource(),
        ) { uri -> configFor(uri.toString())?.let { OkHttpDataSource.Factory(it.okHttp).createDataSource() } }
    }

    @UnstableApi
    private class Routing(private val plain: DataSource, private val relay: (Uri) -> DataSource?) : DataSource {
        private val listeners = ArrayList<TransferListener>()
        private var active: DataSource? = null

        override fun addTransferListener(listener: TransferListener) {
            listeners.add(listener)
            plain.addTransferListener(listener)
        }

        override fun open(dataSpec: DataSpec): Long {
            val r = relay(dataSpec.uri)?.also { src -> listeners.forEach(src::addTransferListener) }
            val d = r ?: plain
            active = d
            return d.open(dataSpec)
        }

        override fun read(buffer: ByteArray, offset: Int, length: Int): Int = active!!.read(buffer, offset, length)
        override fun getUri(): Uri? = active?.uri
        override fun getResponseHeaders(): Map<String, List<String>> = active?.responseHeaders ?: emptyMap()
        override fun close() {
            val a = active ?: return
            active = null
            a.close()
        }
    }
}
