package app.hq360

import org.json.JSONObject

/** What the filter decided about one notification. Only CATCH is ever kept. */
enum class Verdict { NOT_ALLOWED, EMPTY, SENSITIVE, ADVERT, CATCH }

/** The verdict and, for a drop, the id of the rule that dropped it (never the text). */
data class Judgement(val verdict: Verdict, val rule: String?)

class Rule(val id: String, val regex: Regex)

/** Rules shared by every bank (assets/rules/common.json). */
class CommonRules(val amount: Regex, val sensitive: List<Rule>, val sensitiveSoft: List<Rule>, val advert: List<Rule>)

/** One supported bank or payment app (assets/banks/<id>.json). Banks are DATA: adding one is adding a file. */
class Bank(
    val id: String,
    val displayName: String,
    val kind: String, // "bank" or "wallet"
    val packages: Set<String>,
    val formatStatus: String, // "unknown" until real notification formats have been seen
    val extraSensitive: List<Rule>,
    val extraAdvert: List<Rule>,
)

class Catalog(val common: CommonRules, val banks: List<Bank>) {
    fun bankById(id: String): Bank? = banks.firstOrNull { it.id == id }

    /** The bank that owns [pkg] AND is switched on, or null. Everything else is "not allowed": never read. */
    fun enabledBankFor(pkg: String, enabled: Set<String>): Bank? = banks.firstOrNull { it.id in enabled && pkg in it.packages }

    companion object {
        private fun regex(o: JSONObject): Regex {
            val opts = if (o.optString("flags").contains('i')) setOf(RegexOption.IGNORE_CASE) else emptySet()
            return Regex(o.getString("pattern"), opts) // Kotlin adds UNICODE_CASE itself when IGNORE_CASE is set
        }

        private fun rules(o: JSONObject, key: String): List<Rule> {
            val a = o.optJSONArray(key) ?: return emptyList()
            return (0 until a.length()).map { val r = a.getJSONObject(it); Rule(r.getString("id"), regex(r)) }
        }

        fun parse(commonJson: String, bankJsons: List<String>): Catalog {
            val c = JSONObject(commonJson)
            val common = CommonRules(regex(c.getJSONObject("amount")), rules(c, "sensitive"), rules(c, "sensitiveSoft"), rules(c, "advert"))
            val banks = bankJsons.map { j ->
                val b = JSONObject(j)
                val pk = b.getJSONArray("packages")
                Bank(
                    b.getString("id"), b.getString("displayName"), b.optString("kind", "bank"),
                    (0 until pk.length()).map { pk.getString(it) }.toSet(),
                    b.optString("formatStatus", "unknown"), rules(b, "extraSensitive"), rules(b, "extraAdvert"),
                )
            }
            require(banks.map { it.id }.toSet().size == banks.size) { "duplicate bank id" }
            val packages = banks.flatMap { it.packages.toList() }
            require(packages.toSet().size == packages.size) { "a package id belongs to two banks" }
            val ruleIds = common.sensitive.map { it.id } + common.sensitiveSoft.map { it.id } + common.advert.map { it.id } + banks.flatMap { b -> (b.extraSensitive + b.extraAdvert).map { it.id } }
            require(ruleIds.toSet().size == ruleIds.size) { "duplicate rule id" }
            return Catalog(common, banks)
        }
    }
}

/** Pure Kotlin, no Android classes: this is the part with unit tests. */
object NotificationFilter {
    /**
     * [text] is a function so that a notification is never read unless its package belongs to a bank that the user has
     * switched ON: the check comes first and the function is not called otherwise.
     *
     * Order: empty; then a real code (dropped even if the text also has an amount: 3-D Secure messages have both);
     * then an advert word, which drops only a text WITHOUT an amount in a currency (a payment can say "cashback").
     * Shared rules first, then the bank's own.
     */
    fun judge(pkg: String, catalog: Catalog, enabled: Set<String>, text: () -> String): Judgement {
        val bank = catalog.enabledBankFor(pkg, enabled) ?: return Judgement(Verdict.NOT_ALLOWED, null)
        val body = text().trim()
        if (body.isEmpty()) return Judgement(Verdict.EMPTY, "empty")
        (catalog.common.sensitive + bank.extraSensitive).firstOrNull { it.regex.containsMatchIn(body) }
            ?.let { return Judgement(Verdict.SENSITIVE, it.id) }
        if (!catalog.common.amount.containsMatchIn(body)) {
            // "soft" sensitive (login alerts) and adverts drop only a text WITHOUT an amount in a currency
            catalog.common.sensitiveSoft.firstOrNull { it.regex.containsMatchIn(body) }?.let { return Judgement(Verdict.SENSITIVE, it.id) }
            (catalog.common.advert + bank.extraAdvert).firstOrNull { it.regex.containsMatchIn(body) }
                ?.let { return Judgement(Verdict.ADVERT, it.id) }
        }
        return Judgement(Verdict.CATCH, null)
    }

    /**
     * The final gate before anything could ever be SENT (release b onward): any hard code rule matching the raw text blocks it,
     * whatever a parser says. Independent of the judge() result so that a later parser change cannot open a hole.
     */
    fun neverSend(text: String, catalog: Catalog, bank: Bank): Boolean =
        (catalog.common.sensitive + bank.extraSensitive).any { it.regex.containsMatchIn(text.trim()) }

    /** The supported banks that have at least one of their apps on this phone. [isInstalled] asks the package manager. */
    fun installedBanks(catalog: Catalog, isInstalled: (String) -> Boolean): List<Bank> =
        catalog.banks.filter { b -> b.packages.any(isInstalled) }

    /** Every decimal digit (any script) becomes '#': the shape of an amount or a date stays, the figures do not. Words stay as they are. */
    fun mask(s: String): String = buildString(s.length) { for (c in s) append(if (c.isDigit()) '#' else c) }

    /** The exact text that is shown in the dialog and then shared: digits masked, one block per notice. */
    fun shareText(items: List<Pair<String, String>>): String =
        items.joinToString("\n---\n") { (title, body) -> mask(title) + "\n" + mask(body) }
}
