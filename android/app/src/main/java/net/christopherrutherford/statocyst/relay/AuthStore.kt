package net.christopherrutherford.statocyst.relay

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey

/** The Statocyst account refresh token in EncryptedSharedPreferences. Fails closed: with no usable encrypted store nothing is saved. */
class AuthStore(private val context: Context) {
    private val lock = Any()
    private var prefs: SharedPreferences? = null

    private fun open(): SharedPreferences? = synchronized(lock) {
        prefs?.let { return it }
        val app = context.applicationContext
        fun create() = EncryptedSharedPreferences.create(
            app, NAME,
            MasterKey.Builder(app).setKeyScheme(MasterKey.KeyScheme.AES256_GCM).build(),
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
        )
        prefs = try {
            create()
        } catch (first: Exception) {
            Log.w(TAG, "encrypted auth store unreadable; resetting it (signed out)", first)
            try { app.deleteSharedPreferences(NAME); create() } catch (second: Exception) { Log.e(TAG, "encrypted auth store unavailable", second); null }
        }
        prefs
    }

    fun available(): Boolean = open() != null
    fun get(): String? = open()?.getString(KEY, null)?.takeIf { it.isNotEmpty() }

    /** Returns false when the token could not be stored. */
    fun set(token: String?): Boolean {
        val p = open() ?: return false
        return (if (token == null) p.edit().remove(KEY) else p.edit().putString(KEY, token)).commit()
    }

    private companion object {
        const val NAME = "statocyst_account_auth"
        const val KEY = "refresh_token"
        const val TAG = "AuthStore"
    }
}
