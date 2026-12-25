package net.christopherrutherford.statocyst.jellyfin

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import net.christopherrutherford.statocyst.db.MediaItemEntity
import org.json.JSONArray
import org.json.JSONObject
import java.net.URI

/** One signed-in Jellyfin server. [serverId] is the Jellyfin server id, or the URL when unknown. */
data class JellyfinSession(
    val serverId: String,
    val url: String,
    val userId: String,
    val token: String,
)

/**
 * Every signed-in Jellyfin server, so several can feed one library at once.
 *
 * Sessions (which carry access tokens) live in EncryptedSharedPreferences as a JSON
 * array. Earlier builds kept them in plain preferences, either as that array or, before
 * multi-server, as a single session in the old `jellyfin_*` keys; both are migrated
 * into the encrypted store on first read and the plaintext entries are deleted. If the
 * keystore is unusable the store behaves as signed out rather than crashing.
 */
object JellyfinSessions {
    private const val PREFS = "statocyst"
    private const val SECURE_PREFS = "statocyst_jellyfin_sessions"
    private const val KEY = "jellyfin_sessions"
    private const val TAG = "JellyfinSessions"

    private val lock = Any()

    fun all(context: Context): List<JellyfinSession> = synchronized(lock) {
        val prefs = prefs(context) ?: return@synchronized emptyList()
        parse(prefs.getString(KEY, null))
    }

    fun any(context: Context): Boolean = all(context).isNotEmpty()

    fun get(context: Context, serverId: String?): JellyfinSession? {
        if (serverId.isNullOrEmpty()) return null
        return all(context).firstOrNull { it.serverId == serverId }
    }

    /**
     * The session a track streams with. Tracks synced before multi-server carry no
     * server id; they belong to the one session that existed then, so fall back to
     * the first.
     */
    fun forTrack(context: Context, track: MediaItemEntity): JellyfinSession? =
        if (track.serverId.isNullOrEmpty()) all(context).firstOrNull() else get(context, track.serverId)

    /**
     * The session whose server owns [uri], or null for any other host. Servers on
     * one host under different paths (`/stable`, `/unstable`) resolve to the longest
     * matching path so a token is never sent to the wrong one.
     */
    fun forUri(context: Context, uri: String?): JellyfinSession? {
        if (uri.isNullOrEmpty()) return null
        val sessions = all(context).filter { JellyfinAuth.isServerUri(it.url, uri) }
        if (sessions.size <= 1) return sessions.firstOrNull()
        val path = runCatching { URI(uri).path.orEmpty() }.getOrDefault("")
        return sessions
            .filter { path.startsWith(basePath(it.url)) }
            .maxByOrNull { basePath(it.url).length }
            ?: sessions.first()
    }

    fun save(context: Context, session: JellyfinSession) = synchronized(lock) {
        val prefs = prefs(context) ?: run {
            Log.w(TAG, "secure store unavailable; session not saved")
            return@synchronized
        }
        val next = parse(prefs.getString(KEY, null))
            .filterNot { it.serverId == session.serverId || it.url.trimEnd('/') == session.url.trimEnd('/') } + session
        write(prefs, next)
    }

    fun remove(context: Context, serverId: String) = synchronized(lock) {
        val prefs = prefs(context) ?: return@synchronized
        write(prefs, parse(prefs.getString(KEY, null)).filterNot { it.serverId == serverId })
    }

    fun clear(context: Context) = synchronized(lock) {
        prefs(context)?.edit()?.remove(KEY)?.apply()
        removeLegacy(legacyPrefs(context))
    }

    private fun basePath(url: String): String =
        runCatching { URI(url.trim()).path.orEmpty().trimEnd('/') }.getOrDefault("")

    private var securePrefs: SharedPreferences? = null

    private fun legacyPrefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /** The encrypted store with legacy data migrated in, or null when the keystore is unusable. */
    private fun prefs(context: Context): SharedPreferences? {
        securePrefs?.let { return it }
        val app = context.applicationContext
        val created = openSecure(app) ?: return null
        val legacy = legacyPrefs(app)
        try {
            migrate(PrefsVault(legacy), PrefsVault(created))
        } catch (error: Exception) {
            Log.w(TAG, "legacy session migration failed; plaintext left in place", error)
        }
        securePrefs = created
        return created
    }

    private fun openSecure(app: Context): SharedPreferences? {
        fun create() = EncryptedSharedPreferences.create(
            app,
            SECURE_PREFS,
            MasterKey.Builder(app).setKeyScheme(MasterKey.KeyScheme.AES256_GCM).build(),
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
        )
        return try {
            create()
        } catch (first: Exception) {
            Log.w(TAG, "encrypted session store unreadable; resetting it (signed out)", first)
            try {
                app.deleteSharedPreferences(SECURE_PREFS)
                create()
            } catch (second: Exception) {
                Log.e(TAG, "encrypted session store unavailable; staying signed out", second)
                null
            }
        }
    }

    private fun write(prefs: SharedPreferences, sessions: List<JellyfinSession>) {
        prefs.edit().putString(KEY, toJson(sessions)).apply()
    }

    private fun parse(raw: String?): List<JellyfinSession> {
        if (raw.isNullOrEmpty()) return emptyList()
        return try {
            val array = JSONArray(raw)
            (0 until array.length()).mapNotNull { index ->
                val item = array.optJSONObject(index) ?: return@mapNotNull null
                val url = item.optString("url")
                val token = item.optString("token")
                if (url.isEmpty() || token.isEmpty()) return@mapNotNull null
                JellyfinSession(
                    serverId = item.optString("serverId").ifEmpty { url },
                    url = url,
                    userId = item.optString("userId"),
                    token = token,
                )
            }
        } catch (_: Exception) {
            emptyList()
        }
    }

    /** Minimal key/value surface so the migration can be unit-tested without Android. */
    internal interface Vault {
        fun get(key: String): String?
        fun put(key: String, value: String)
        fun remove(vararg keys: String)
    }

    private class PrefsVault(private val prefs: SharedPreferences) : Vault {
        override fun get(key: String): String? = prefs.getString(key, null)
        // commit(): the plaintext copy is deleted right after, so the write must be durable first.
        override fun put(key: String, value: String) {
            check(prefs.edit().putString(key, value).commit()) { "write failed" }
        }
        override fun remove(vararg keys: String) {
            val edit = prefs.edit()
            keys.forEach { edit.remove(it) }
            edit.commit()
        }
    }

    private val LEGACY_KEYS = arrayOf(
        KEY, "jellyfin_url", "jellyfin_user_id", "jellyfin_token", "jellyfin_server_id",
    )

    /**
     * Moves sessions from the plaintext [legacy] store (the JSON array, or the pre-multi-server
     * single-session keys) into [secure], then deletes every legacy entry. An existing secure
     * array wins. If writing the secure store throws, the legacy entries are left untouched.
     */
    internal fun migrate(legacy: Vault, secure: Vault) {
        if (secure.get(KEY) == null) {
            val array = legacy.get(KEY)?.takeIf { parse(it).isNotEmpty() }
            val adopted = array ?: run {
                val token = legacy.get("jellyfin_token")
                val url = legacy.get("jellyfin_url")
                if (token.isNullOrEmpty() || url.isNullOrEmpty()) null else toJson(
                    listOf(
                        JellyfinSession(
                            serverId = legacy.get("jellyfin_server_id")?.takeIf { it.isNotEmpty() } ?: url,
                            url = url,
                            userId = legacy.get("jellyfin_user_id").orEmpty(),
                            token = token,
                        ),
                    ),
                )
            }
            if (adopted != null) secure.put(KEY, adopted)
        }
        legacy.remove(*LEGACY_KEYS)
    }

    private fun removeLegacy(prefs: SharedPreferences) {
        prefs.edit().remove(KEY).remove("jellyfin_url").remove("jellyfin_user_id")
            .remove("jellyfin_token").remove("jellyfin_server_id").apply()
    }

    private fun toJson(sessions: List<JellyfinSession>): String {
        val array = JSONArray()
        sessions.forEach {
            array.put(
                JSONObject()
                    .put("serverId", it.serverId)
                    .put("url", it.url)
                    .put("userId", it.userId)
                    .put("token", it.token),
            )
        }
        return array.toString()
    }
}
