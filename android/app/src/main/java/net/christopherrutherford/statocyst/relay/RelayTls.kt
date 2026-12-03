package net.christopherrutherford.statocyst.relay

import android.os.Build
import okhttp3.ConnectionSpec
import okhttp3.OkHttpClient
import okhttp3.Protocol
import java.io.ByteArrayInputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.security.KeyStore
import java.security.Principal
import java.security.PrivateKey
import java.security.cert.CertificateException
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import javax.net.SocketFactory
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.KeyManager
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLParameters
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.TrustManager
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509KeyManager
import javax.net.ssl.X509TrustManager

const val PAIR_ALPN = "statocyst-pair/1"
const val MTLS_ALPN = "http/1.1"

/** Pinned mTLS to the relay (PROTOCOL.md section 5): client certificate, system chain validation, hostname, and the plugin SPKI pin. */
object RelayTls {
    fun spkiSha256(cert: X509Certificate): ByteArray = Csr.sha256(cert.publicKey.encoded)

    /** System trust, plus [extraCaPem] when set (debug test stacks only). */
    fun systemTrustManager(extraCaPem: String? = null): X509TrustManager {
        fun of(ks: KeyStore?): X509TrustManager =
            TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).run {
                init(ks)
                trustManagers.filterIsInstance<X509TrustManager>().first()
            }
        val system = of(null)
        if (extraCaPem.isNullOrEmpty()) return system
        val certs = CertificateFactory.getInstance("X.509").generateCertificates(ByteArrayInputStream(extraCaPem.toByteArray()))
        val ks = KeyStore.getInstance(KeyStore.getDefaultType()).apply { load(null) }
        certs.forEachIndexed { i, c -> ks.setCertificateEntry("extra$i", c) }
        return FirstOf(listOf(system, of(ks)))
    }

    /** Accepts a chain when any member does. */
    private class FirstOf(private val tms: List<X509TrustManager>) : X509TrustManager {
        override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) = tms.first().checkClientTrusted(chain, authType)
        override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
            var last: CertificateException? = null
            for (tm in tms) {
                try { tm.checkServerTrusted(chain, authType); return } catch (e: CertificateException) { last = e }
            }
            throw last ?: CertificateException("untrusted")
        }
        override fun getAcceptedIssuers(): Array<X509Certificate> = tms.flatMap { it.acceptedIssuers.toList() }.toTypedArray()
    }

    /** Runs the [delegate] validation first and then requires the leaf SPKI SHA-256 to equal [pin]. */
    class PinTrustManager(private val delegate: X509TrustManager, private val pin: ByteArray) : X509TrustManager {
        override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) = delegate.checkClientTrusted(chain, authType)
        override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
            delegate.checkServerTrusted(chain, authType)
            if (chain.isEmpty() || pin.size != 32 || !java.security.MessageDigest.isEqual(spkiSha256(chain[0]), pin)) {
                throw CertificateException("The relay certificate does not match the pinned identity.")
            }
        }
        override fun getAcceptedIssuers(): Array<X509Certificate> = delegate.acceptedIssuers
    }

    /** RFC 6125 style: SAN dNSName only, one wildcard allowed as the whole left-most label. No CN fallback. */
    fun hostMatches(host: String, cert: X509Certificate): Boolean {
        val h = host.lowercase().trimEnd('.')
        val names = try { cert.subjectAlternativeNames } catch (_: Exception) { null } ?: return false
        return names.any { entry ->
            if (entry.size < 2 || entry[0] != 2) return@any false
            val n = (entry[1] as? String)?.lowercase()?.trimEnd('.') ?: return@any false
            if (n.startsWith("*.")) {
                val suffix = n.substring(1)
                h.endsWith(suffix) && h.length > suffix.length && !h.substring(0, h.length - suffix.length).contains('.')
            } else n == h
        }
    }

    /** Verifies the session's leaf against the relay host (not the URL host, which a debug override may have replaced by an IP). */
    class RelayHostnameVerifier(private val relayHost: String) : HostnameVerifier {
        override fun verify(hostname: String?, session: javax.net.ssl.SSLSession?): Boolean = try {
            val leaf = session?.peerCertificates?.firstOrNull() as? X509Certificate
            leaf != null && hostMatches(relayHost, leaf)
        } catch (_: Exception) {
            false
        }
    }

    /** Presents the Keystore device key and certificate; the key never leaves the Keystore. */
    class DeviceKeyManager(private val key: PrivateKey, private val chain: Array<X509Certificate>) : X509KeyManager {
        override fun getClientAliases(keyType: String?, issuers: Array<Principal>?) = arrayOf(ALIAS)
        override fun chooseClientAlias(keyType: Array<String>?, issuers: Array<Principal>?, socket: Socket?) = ALIAS
        override fun getServerAliases(keyType: String?, issuers: Array<Principal>?): Array<String>? = null
        override fun chooseServerAlias(keyType: String?, issuers: Array<Principal>?, socket: Socket?): String? = null
        override fun getCertificateChain(alias: String?) = if (alias == ALIAS) chain else null
        override fun getPrivateKey(alias: String?) = if (alias == ALIAS) key else null
        private companion object { const val ALIAS = "relay-device" }
    }

    /**
     * Wraps a factory so every socket offers ALPN `http/1.1` only (never statocyst-pair/1) and, when a debug override
     * redirected the URL to an IP, keeps SNI and verification on the real relay host.
     */
    class MtlsSocketFactory(private val delegate: SSLSocketFactory, private val relayHost: String) : SSLSocketFactory() {
        private fun <T : Socket> T.prepared(): T {
            if (this is SSLSocket && Build.VERSION.SDK_INT >= 29) {
                sslParameters = sslParameters.apply { applicationProtocols = arrayOf(MTLS_ALPN) }
            }
            return this
        }
        override fun getDefaultCipherSuites(): Array<String> = delegate.defaultCipherSuites
        override fun getSupportedCipherSuites(): Array<String> = delegate.supportedCipherSuites
        override fun createSocket(s: Socket, host: String, port: Int, autoClose: Boolean): Socket =
            delegate.createSocket(s, relayHost, port, autoClose).prepared()
        override fun createSocket(host: String, port: Int): Socket = delegate.createSocket(host, port).prepared()
        override fun createSocket(host: String, port: Int, local: InetAddress, lport: Int): Socket = delegate.createSocket(host, port, local, lport).prepared()
        override fun createSocket(host: InetAddress, port: Int): Socket = delegate.createSocket(host, port).prepared()
        override fun createSocket(host: InetAddress, port: Int, local: InetAddress, lport: Int): Socket = delegate.createSocket(host, port, local, lport).prepared()
        override fun createSocket(): Socket = delegate.createSocket().prepared()
    }

    /** Everything needed to talk to one paired relay host. Immutable; rebuilt when the pairing or debug overrides change. */
    class Config(val identity: RelayIdentity, val dev: RelayDev, key: PrivateKey) {
        val host: String = identity.relayHost
        val pin: ByteArray = identity.pluginSpkiSha256.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
        val trustManager: X509TrustManager = PinTrustManager(systemTrustManager(dev.extraCaPem), pin)
        val verifier: HostnameVerifier = RelayHostnameVerifier(host)
        private val sslContext: SSLContext = SSLContext.getInstance("TLS").apply {
            val cert = CertificateFactory.getInstance("X.509")
                .generateCertificate(ByteArrayInputStream(B64.decode(identity.certDer))) as X509Certificate
            init(arrayOf<KeyManager>(DeviceKeyManager(key, arrayOf(cert))), arrayOf<TrustManager>(trustManager), null)
        }
        val socketFactory: SSLSocketFactory = MtlsSocketFactory(sslContext.socketFactory, host)

        /** For OkHttp (Media3 playback). Redirects are not followed: the Jellyfin token must not leave the host. */
        val okHttp: OkHttpClient by lazy {
            val override = dev.target(host)
            OkHttpClient.Builder()
                .sslSocketFactory(MtlsSocketFactory(sslContext.socketFactory, host), trustManager)
                .hostnameVerifier(verifier)
                .protocols(listOf(Protocol.HTTP_1_1))
                .connectionSpecs(listOf(ConnectionSpec.MODERN_TLS))
                .followRedirects(false)
                .followSslRedirects(false)
                .apply {
                    if (override != null) {
                        dns(object : okhttp3.Dns {
                            override fun lookup(hostname: String): List<InetAddress> = listOf(InetAddress.getByName(override.first))
                        })
                        override.second?.let { port -> socketFactory(PortOverrideSocketFactory(port)) }
                    }
                }
                .build()
        }
    }

    /** Debug only: connects every socket to a fixed port, whatever address okhttp asked for. */
    private class PortOverrideSocketFactory(private val port: Int) : SocketFactory() {
        private fun s() = object : Socket() {
            override fun connect(endpoint: java.net.SocketAddress, timeout: Int) {
                val a = endpoint as InetSocketAddress
                // `port` would resolve to Socket.getPort() (0 before connect), not the factory's override.
                super.connect(InetSocketAddress(a.address, this@PortOverrideSocketFactory.port), timeout)
            }
        }
        override fun createSocket(): Socket = s()
        override fun createSocket(host: String?, port: Int): Socket = s().also { it.connect(InetSocketAddress(host, port)) }
        override fun createSocket(host: String?, port: Int, local: InetAddress?, lport: Int): Socket = createSocket(host, port)
        override fun createSocket(host: InetAddress?, port: Int): Socket = s().also { it.connect(InetSocketAddress(host, port)) }
        override fun createSocket(host: InetAddress?, port: Int, local: InetAddress?, lport: Int): Socket = createSocket(host, port)
    }
}
