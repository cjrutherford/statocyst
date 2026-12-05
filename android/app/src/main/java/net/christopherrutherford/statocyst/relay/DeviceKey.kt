package net.christopherrutherford.statocyst.relay

import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import java.io.ByteArrayOutputStream
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.PublicKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec

/** Minimal DER + PKCS#10 for the pairing CSR (ECDSA P-256, ecdsa-with-SHA256). Pure, so it is unit-testable on the JVM. */
object Csr {
    private fun derLength(n: Int): ByteArray = when {
        n < 128 -> byteArrayOf(n.toByte())
        n < 256 -> byteArrayOf(0x81.toByte(), n.toByte())
        else -> byteArrayOf(0x82.toByte(), (n shr 8).toByte(), n.toByte())
    }

    internal fun tlv(tag: Int, vararg content: ByteArray): ByteArray {
        val body = ByteArrayOutputStream().also { out -> content.forEach { out.write(it) } }.toByteArray()
        return byteArrayOf(tag.toByte()) + derLength(body.size) + body
    }

    fun sha256(data: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(data)

    /**
     * @param spki DER SubjectPublicKeyInfo of the device key
     * @param sign signs the DER CertificationRequestInfo, returning an ASN.1 DER ECDSA signature
     */
    fun build(spki: ByteArray, commonName: String, sign: (ByteArray) -> ByteArray): ByteArray {
        val info = tlv(
            0x30,
            tlv(0x02, byteArrayOf(0)),
            tlv(0x30, tlv(0x31, tlv(0x30, tlv(0x06, byteArrayOf(0x55, 0x04, 0x03)), tlv(0x0c, commonName.toByteArray())))),
            spki,
            byteArrayOf(0xa0.toByte(), 0x00),
        )
        val signature = sign(info)
        return tlv(
            0x30,
            info,
            tlv(0x30, tlv(0x06, byteArrayOf(0x2a, 0x86.toByte(), 0x48, 0xce.toByte(), 0x3d, 0x04, 0x03, 0x02))),
            tlv(0x03, byteArrayOf(0), signature),
        )
    }
}

/** What pairing needs from the device key; lets the exchange be tested without the Android Keystore. */
interface Enrollee {
    /** DER SubjectPublicKeyInfo. */
    val spki: ByteArray

    /** ADa: SHA-256 of the SPKI DER. */
    val spkiSha256: ByteArray get() = Csr.sha256(spki)

    fun csr(commonName: String): ByteArray
}

/** A non-exportable EC P-256 key in the Android Keystore (StrongBox-backed when the device has one). */
class DeviceKey(val alias: String, val privateKey: PrivateKey, val publicKey: PublicKey) : Enrollee {
    override val spki: ByteArray get() = publicKey.encoded

    override fun csr(commonName: String): ByteArray = Csr.build(spki, commonName) { data ->
        Signature.getInstance("SHA256withECDSA").run {
            initSign(privateKey)
            update(data)
            sign()
        }
    }

    companion object {
        private const val PROVIDER = "AndroidKeyStore"

        private fun spec(alias: String, strongBox: Boolean): KeyGenParameterSpec =
            KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
                .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                // CSR and TLS 1.2/1.3 client-auth signatures between them use several digests.
                .setDigests(
                    KeyProperties.DIGEST_NONE, KeyProperties.DIGEST_SHA1, KeyProperties.DIGEST_SHA256,
                    KeyProperties.DIGEST_SHA384, KeyProperties.DIGEST_SHA512,
                )
                .apply { if (strongBox && Build.VERSION.SDK_INT >= 28) setIsStrongBoxBacked(true) }
                .build()

        private fun store(): KeyStore = KeyStore.getInstance(PROVIDER).apply { load(null) }

        fun generate(alias: String): DeviceKey {
            fun gen(strongBox: Boolean): java.security.KeyPair =
                KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, PROVIDER).run {
                    initialize(spec(alias, strongBox))
                    generateKeyPair()
                }
            val pair = try {
                if (Build.VERSION.SDK_INT >= 28) gen(true) else gen(false)
            } catch (_: StrongBoxUnavailableException) {
                gen(false)
            } catch (_: java.security.ProviderException) {
                // Some devices report StrongBox absent by a generic ProviderException.
                gen(false)
            }
            return DeviceKey(alias, pair.private, pair.public)
        }

        fun load(alias: String): DeviceKey? {
            val ks = store()
            val key = ks.getKey(alias, null) as? PrivateKey ?: return null
            val pub = ks.getCertificate(alias)?.publicKey ?: return null
            return DeviceKey(alias, key, pub)
        }

        fun delete(alias: String) {
            try {
                store().deleteEntry(alias)
            } catch (_: Exception) {
            }
        }
    }
}
