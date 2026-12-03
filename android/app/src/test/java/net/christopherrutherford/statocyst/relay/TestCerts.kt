package net.christopherrutherford.statocyst.relay

import org.bouncycastle.asn1.x500.X500Name
import org.bouncycastle.asn1.x509.Extension
import org.bouncycastle.asn1.x509.GeneralName
import org.bouncycastle.asn1.x509.GeneralNames
import org.bouncycastle.cert.jcajce.JcaX509CertificateConverter
import org.bouncycastle.cert.jcajce.JcaX509v3CertificateBuilder
import org.bouncycastle.operator.jcajce.JcaContentSignerBuilder
import java.math.BigInteger
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.cert.X509Certificate
import java.security.spec.ECGenParameterSpec
import java.util.Date

object TestCerts {
    fun ecKey(): KeyPair = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()

    fun selfSigned(pair: KeyPair, cn: String = "test", vararg dns: String): X509Certificate {
        val name = X500Name("CN=$cn")
        val b = JcaX509v3CertificateBuilder(name, BigInteger.valueOf(System.nanoTime()), Date(System.currentTimeMillis() - 60_000), Date(System.currentTimeMillis() + 3_600_000), name, pair.public)
        if (dns.isNotEmpty()) b.addExtension(Extension.subjectAlternativeName, false, GeneralNames(dns.map { GeneralName(GeneralName.dNSName, it) }.toTypedArray()))
        return JcaX509CertificateConverter().getCertificate(b.build(JcaContentSignerBuilder("SHA256withECDSA").build(pair.private)))
    }

    /** An Enrollee backed by a plain JVM key, so pairing runs off-device. */
    class JvmEnrollee(val pair: KeyPair = ecKey()) : Enrollee {
        override val spki: ByteArray get() = pair.public.encoded
        override fun csr(commonName: String): ByteArray = Csr.build(spki, commonName) { data ->
            Signature.getInstance("SHA256withECDSA").run { initSign(pair.private); update(data); sign() }
        }
    }
}
