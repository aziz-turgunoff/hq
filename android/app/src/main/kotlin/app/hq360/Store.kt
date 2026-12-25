package app.hq360

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/** One caught notice, as it was shown on the phone. Kept only in this app's private storage. */
data class Caught(val at: Long, val title: String, val text: String)

/** One dropped notice: only WHEN and WHICH RULE. The text of a dropped notice is never stored. */
data class Dropped(val at: Long, val verdict: String, val rule: String)

/**
 * Private storage: the user's agreement, which banks are switched on (none by default), the last [MAX] caught notices,
 * the last [MAX_DROPPED] drops (time and rule id only) and a sign of life. Excluded from backup and transfer
 * (see res/xml/data_extraction_rules.xml). [deleteAll] erases all of it, the agreement included.
 */
class Store(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("hq360_reader", Context.MODE_PRIVATE)

    // --- agreement ---
    fun consented(): Boolean = prefs.getInt("consent_version", 0) == CONSENT_VERSION
    fun setConsented() = prefs.edit().putInt("consent_version", CONSENT_VERSION).apply()

    // --- first start: the reader opens by itself once, so it can be reached without the website ---
    fun firstStartDone(): Boolean = prefs.getBoolean("first_start_done", false)
    fun setFirstStartDone() = prefs.edit().putBoolean("first_start_done", true).apply()

    // --- banks: all off until the user switches one on ---
    fun enabledBanks(): Set<String> = prefs.getStringSet("enabled_banks", emptySet())?.toSet() ?: emptySet()

    @Synchronized
    fun setBank(id: String, on: Boolean) {
        val s = enabledBanks().toMutableSet()
        if (on) s.add(id) else s.remove(id)
        prefs.edit().putStringSet("enabled_banks", s).apply()
    }

    // --- caught and dropped ---
    fun list(): List<Caught> {
        val a = JSONArray(prefs.getString("list", "[]"))
        return (0 until a.length()).map { val o = a.getJSONObject(it); Caught(o.getLong("at"), o.getString("title"), o.getString("text")) }
    }

    @Synchronized
    fun add(c: Caught) {
        val a = JSONArray()
        for (x in (listOf(c) + list()).take(MAX)) a.put(JSONObject().put("at", x.at).put("title", x.title).put("text", x.text))
        prefs.edit().putString("list", a.toString()).apply()
    }

    fun dropped(): List<Dropped> {
        val a = JSONArray(prefs.getString("dropped", "[]"))
        return (0 until a.length()).map { val o = a.getJSONObject(it); Dropped(o.getLong("at"), o.getString("verdict"), o.getString("rule")) }
    }

    @Synchronized
    fun addDropped(d: Dropped) {
        val a = JSONArray()
        for (x in (listOf(d) + dropped()).take(MAX_DROPPED)) a.put(JSONObject().put("at", x.at).put("verdict", x.verdict).put("rule", x.rule))
        prefs.edit().putString("dropped", a.toString()).apply()
    }

    /** Sign of life: the listener is connected / saw a notification of a switched-on bank. Time only. */
    fun beat(kind: String, now: Long = System.currentTimeMillis()) = prefs.edit().putLong("beat_$kind", now).apply()
    fun beatAt(kind: String): Long = prefs.getLong("beat_$kind", 0L)

    /** "Delete everything": every key, so reading stops until the user agrees and switches a bank on again. */
    @Synchronized
    fun deleteAll() = prefs.edit().clear().commit()

    companion object {
        /** Raise this when the disclosure text changes: everyone is asked to agree again. */
        const val CONSENT_VERSION = 1
        const val MAX = 50
        const val MAX_DROPPED = 100
    }
}
