package net.christopherrutherford.statocyst.relay

import org.bouncycastle.operator.jcajce.JcaContentVerifierProviderBuilder
import org.bouncycastle.pkcs.PKCS10CertificationRequest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CsrTest {
    @Test fun parsesBackAndVerifies() {
        val e = TestCerts.JvmEnrollee()
        val der = e.csr("My Phone")
        val req = PKCS10CertificationRequest(der) // strict DER parse
        assertEquals("CN=My Phone", req.subject.toString())
        assertEquals("1.2.840.10045.4.3.2", req.signatureAlgorithm.algorithm.id) // ecdsa-with-SHA256
        assertArrayEquals(e.spki, req.subjectPublicKeyInfo.encoded)
        assertEquals("1.2.840.10045.2.1", req.subjectPublicKeyInfo.algorithm.algorithm.id)
        assertEquals("1.2.840.10045.3.1.7", req.subjectPublicKeyInfo.algorithm.parameters.toString()) // prime256v1
        val verifier = JcaContentVerifierProviderBuilder().build(e.pair.public)
        assertTrue("proof of possession", req.isSignatureValid(verifier))
    }

    @Test fun tamperedRequestFailsVerification() {
        val e = TestCerts.JvmEnrollee()
        val der = e.csr("My Phone")
        val i = der.indexOf('P'.code.toByte())
        der[i] = 'Q'.code.toByte()
        assertFalse(PKCS10CertificationRequest(der).isSignatureValid(JcaContentVerifierProviderBuilder().build(e.pair.public)))
    }

    @Test fun adaIsSpkiHashAndLongNamesUseLongFormLengths() {
        val e = TestCerts.JvmEnrollee()
        assertArrayEquals(java.security.MessageDigest.getInstance("SHA-256").digest(e.spki), e.spkiSha256)
        val der = e.csr("x".repeat(64))
        assertEquals(0x30, der[0].toInt())
        assertEquals("CN=" + "x".repeat(64), PKCS10CertificationRequest(der).subject.toString())
    }
}
