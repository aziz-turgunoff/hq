package app.hq360

import android.content.Context

/** Loads the catalog from the app's assets: rules/common.json and one file per bank in banks/. */
object Catalogs {
    @Volatile private var cached: Catalog? = null

    fun get(context: Context): Catalog = cached ?: synchronized(this) {
        cached ?: load(context).also { cached = it }
    }

    private fun load(context: Context): Catalog {
        val am = context.applicationContext.assets
        fun read(path: String) = am.open(path).bufferedReader().use { it.readText() }
        val bankFiles = (am.list("banks") ?: emptyArray()).filter { it.endsWith(".json") }.sorted()
        return Catalog.parse(read("rules/common.json"), bankFiles.map { read("banks/$it") })
    }
}
