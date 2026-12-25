package app.hq360

import java.util.Locale

/**
 * Phone makers whose Android adds its own battery / autostart switches that can stop the notification listener.
 * Only TEXT steps per maker: no deep link into a maker's settings screen (those are not guaranteed to exist; opening one
 * needs a package-visibility entry and a real device to test). General steps are always shown as well.
 */
enum class Maker(val key: String, val label: String?) {
    SAMSUNG("samsung", "Samsung"),
    XIAOMI("xiaomi", "Xiaomi / Redmi / POCO"),
    HUAWEI("huawei", "Huawei / Honor"),
    OPPO("oppo", "Oppo / Realme / Vivo"),
    TECNO("tecno", "Tecno / Infinix / itel"),
    PLAIN("plain", null); // plain Android and every maker not listed: general steps only

    val stepsStringName get() = "steps_$key"

    companion object {
        private val groups = mapOf(
            SAMSUNG to setOf("samsung"),
            XIAOMI to setOf("xiaomi", "redmi", "poco"),
            HUAWEI to setOf("huawei", "honor"),
            OPPO to setOf("oppo", "realme", "vivo"),
            TECNO to setOf("tecno", "infinix", "itel", "transsion"),
        )

        /** [manufacturer] is Build.MANUFACTURER, [brand] is Build.BRAND. Either may be null or odd; unknown = PLAIN. */
        fun detect(manufacturer: String?, brand: String?): Maker {
            val names = listOfNotNull(manufacturer, brand).map { it.trim().lowercase(Locale.ROOT) }.filter { it.isNotEmpty() }
            return groups.entries.firstOrNull { (_, set) -> names.any { n -> set.any { n == it || n.startsWith("$it ") } } }?.key ?: PLAIN
        }
    }
}
