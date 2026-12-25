package app.hq360

import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** Runs the same data files as check/filter-rules.test.mjs. All texts in the case files are INVENTED. Paths are relative to app/. */
class NotificationFilterTest {
    private fun read(p: String) = File(p).readText()
    private val common = read("src/main/assets/rules/common.json")
    private val realBanks = File("src/main/assets/banks").listFiles { f -> f.name.endsWith(".json") }!!.sortedBy { it.name }.map { it.readText() }
    private val demo = read("src/test/resources/banks-test/demo.json")
    private val real = Catalog.parse(common, realBanks)
    private val withDemo = Catalog.parse(common, realBanks + demo)

    private fun caseFiles() = File("src/test/resources/cases").listFiles { f -> f.name.endsWith(".json") }!!.sortedBy { it.name }.map { it.name to JSONObject(it.readText()) }
    private fun JSONArray.objects() = (0 until length()).map { getJSONObject(it) }
    private fun strings(a: JSONArray?) = a?.let { (0 until it.length()).map { i -> it.getString(i) } }

    @Test
    fun judgeCasesPerBank() {
        var n = 0
        for ((file, data) in caseFiles()) for (c in data.optJSONArray("judge")?.objects().orEmpty()) {
            n++
            val enabled = (strings(c.optJSONArray("enabled")) ?: strings(data.optJSONArray("enabled")) ?: listOf(data.getString("bank"))).toSet()
            var reads = 0
            val j = NotificationFilter.judge(c.getString("pkg"), withDemo, enabled) { reads++; c.getString("text") }
            val label = file + ": " + c.getString("name")
            assertEquals(label, Verdict.valueOf(c.getString("verdict")), j.verdict)
            if (c.has("rule")) assertEquals(label, c.getString("rule"), j.rule)
            if (j.verdict == Verdict.CATCH || j.verdict == Verdict.NOT_ALLOWED) assertNull(label, j.rule)
            if (j.verdict == Verdict.NOT_ALLOWED) assertEquals("a bank that is off or unknown must never be read: $label", 0, reads)
        }
        assertTrue(n > 60)
    }

    @Test
    fun sendGateBlocksEveryHardCodeDropAndNothingElse() {
        for ((file, data) in caseFiles()) for (c in data.optJSONArray("judge")?.objects().orEmpty()) {
            val enabled = (strings(c.optJSONArray("enabled")) ?: strings(data.optJSONArray("enabled")) ?: listOf(data.getString("bank"))).toSet()
            val bank = withDemo.banks.firstOrNull { c.getString("pkg") in it.packages } ?: continue
            if (bank.id !in enabled) continue
            val hard = c.getString("verdict") == "SENSITIVE" && withDemo.common.sensitiveSoft.none { it.id == c.optString("rule") }
            assertEquals(file + ": " + c.getString("name"), hard, NotificationFilter.neverSend(c.getString("text"), withDemo, bank))
        }
    }

    @Test
    fun maskCases() {
        val common = caseFiles().first { it.first == "common.json" }.second
        for (c in common.getJSONArray("mask").objects()) assertEquals(c.getString("in"), c.getString("out"), NotificationFilter.mask(c.getString("in")))
    }

    @Test
    fun shareTextHasNoDigitsAndKeepsWords() {
        val out = NotificationFilter.shareText(listOf("Payment 12" to "Shop DEMO SHOP 50 000.00 UZS *1234", "T" to "Transfer to DEMO PERSON 7"))
        assertFalse(out.any { it.isDigit() })
        assertTrue("shop names stay visible, and the dialog says so", out.contains("DEMO SHOP") && out.contains("DEMO PERSON"))
    }

    @Test
    fun noBankIsOnByDefaultAndNothingIsReadWhenNoneIsEnabled() {
        for (b in real.banks) for (p in b.packages) {
            var reads = 0
            assertEquals(Verdict.NOT_ALLOWED, NotificationFilter.judge(p, real, emptySet()) { reads++; "x" }.verdict)
            assertEquals(0, reads)
        }
    }

    @Test
    fun aPhoneWithoutAnySupportedBankHasNoInstalledBanks() {
        assertTrue(NotificationFilter.installedBanks(real) { false }.isEmpty())
        assertEquals(listOf("uzum"), NotificationFilter.installedBanks(real) { it == "uz.kapitalbank.android" }.map { it.id })
        assertEquals(listOf("demo"), NotificationFilter.installedBanks(withDemo) { it == "com.example.demobank.lite" }.map { it.id })
    }

    @Test
    fun catalogRefusesDuplicates() {
        val b = realBanks[0]
        assertThrows(IllegalArgumentException::class.java) { Catalog.parse(common, listOf(b, b)) }
        val other = JSONObject(b).put("id", "other").toString()
        assertThrows(IllegalArgumentException::class.java) { Catalog.parse(common, listOf(b, other)) }
    }

    @Test
    fun everyBankFileIsConfirmedAndFormatIsUnknown() {
        for (b in realBanks.map { JSONObject(it) }) {
            assertTrue(b.getString("packageSource").contains("play.google.com/store/apps/details?id="))
            assertEquals("unknown", b.getString("formatStatus"))
            assertEquals(0, b.getJSONArray("formats").length())
        }
        assertFalse(real.banks.any { "uz.uzum.app" in it.packages })
    }

    @Test
    fun manifestQueriesMatchBankPackagesAndHaveNoPermissions() {
        val m = read("src/main/AndroidManifest.xml").replace(Regex("<!--[\\s\\S]*?-->"), "")
        val q = Regex("<package android:name=\"([^\"]+)\"\\s*/>").findAll(m).map { it.groupValues[1] }.sorted().toList()
        assertEquals(real.banks.flatMap { it.packages }.sorted(), q)
        assertFalse(m.contains("QUERY_ALL_PACKAGES"))
        assertFalse(m.contains("<uses-permission"))
    }

    @Test
    fun makerDetection() {
        val t = listOf(
            Triple("samsung", "samsung", Maker.SAMSUNG), Triple("Xiaomi", "Redmi", Maker.XIAOMI), Triple("Xiaomi", "POCO", Maker.XIAOMI),
            Triple("HUAWEI", "HONOR", Maker.HUAWEI), Triple("HONOR", "HONOR", Maker.HUAWEI), Triple("OPPO", "realme", Maker.OPPO),
            Triple("vivo", "vivo", Maker.OPPO), Triple("TECNO", "TECNO", Maker.TECNO), Triple("INFINIX", "Infinix", Maker.TECNO),
            Triple("itel", "itel", Maker.TECNO), Triple("Google", "google", Maker.PLAIN), Triple("motorola", "motorola", Maker.PLAIN),
            Triple("", "", Maker.PLAIN), Triple(null, null, Maker.PLAIN), Triple("  SAMSUNG ", null, Maker.SAMSUNG),
        )
        for ((m, b, want) in t) assertEquals("$m/$b", want, Maker.detect(m, b))
    }

    @Test
    fun everyMakerHasStepsInAllThreeLanguagesAndTheLanguagesHaveTheSameKeys() {
        fun keys(p: String) = Regex("<string name=\"([^\"]+)\">").findAll(read(p)).map { it.groupValues[1] }.toSet()
        val en = keys("src/main/res/values/strings.xml")
        assertEquals(en, keys("src/main/res/values-ru/strings.xml"))
        assertEquals(en, keys("src/main/res/values-uz/strings.xml"))
        for (m in Maker.entries) assertTrue(m.stepsStringName, m.stepsStringName in en)
    }
}
