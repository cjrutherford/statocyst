package net.christopherrutherford.statocyst.relay

/** Mirrors RelayErrorCode in libs/contracts (PROTOCOL.md error codes plus transport failures). */
class RelayError(val code: String, message: String) : Exception(message)
