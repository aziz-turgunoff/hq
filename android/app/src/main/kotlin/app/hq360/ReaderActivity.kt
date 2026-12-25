package app.hq360

import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.text.format.DateFormat
import android.util.TypedValue
import android.view.View
import android.widget.Button
import android.widget.CheckBox
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView
import android.widget.Toast
import java.util.Date

/**
 * Two screens in one activity. First launch: the disclosure page with an explicit Agree button, BEFORE anything that
 * leads to notification access. Then the main screen: banks (all off), access and setup, what was caught, what was dropped
 * (time and rule id only), share after a preview, and "Delete everything".
 * Layout is built in code with sp text sizes inside a ScrollView, so large fonts scroll; no colours are set (system theme:
 * dark mode follows the phone); buttons are at least 48dp high; text is real text for screen readers.
 */
class ReaderActivity : Activity() {
    private lateinit var store: Store
    private lateinit var catalog: Catalog
    private val checks = mutableListOf<Pair<CheckBox, Caught>>()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = Store(this)
        catalog = Catalogs.get(this)
    }

    override fun onResume() {
        super.onResume()
        if (store.consented()) showHome() else showConsent()
    }

    // ---------- small view helpers ----------
    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    private fun page(build: LinearLayout.() -> Unit) {
        val col = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(16), dp(16), dp(16), dp(24)) }
        col.build()
        setContentView(ScrollView(this).apply { isFillViewport = true; addView(col) })
    }

    private fun LinearLayout.text(s: String, sizeSp: Float = 16f, heading: Boolean = false, topDp: Int = 8): TextView =
        TextView(this@ReaderActivity).apply {
            text = s
            setTextSize(TypedValue.COMPLEX_UNIT_SP, sizeSp)
            setPadding(0, dp(topDp), 0, 0)
            if (heading) {
                setTypeface(typeface, android.graphics.Typeface.BOLD)
                if (Build.VERSION.SDK_INT >= 28) isAccessibilityHeading = true
            }
            setTextIsSelectable(false)
        }.also { addView(it) }

    private fun LinearLayout.button(label: String, onClick: () -> Unit): Button =
        Button(this@ReaderActivity).apply {
            text = label
            isAllCaps = false
            minHeight = dp(48)
            setOnClickListener { onClick() }
        }.also { addView(it) }

    private fun time(ms: Long): String = if (ms == 0L) getString(R.string.status_never) else DateFormat.format("dd MMM HH:mm:ss", Date(ms)).toString()

    private fun accessOn(): Boolean = Settings.Secure.getString(contentResolver, "enabled_notification_listeners").orEmpty().contains(packageName)

    @Suppress("DEPRECATION")
    private fun isInstalled(pkg: String): Boolean = try { packageManager.getPackageInfo(pkg, 0); true } catch (_: PackageManager.NameNotFoundException) { false }

    /**
     * Opens a system screen. Just starts it: asking the package manager first can answer "none" on Android 11+ (package visibility) although the
     * screen exists. If the phone has no such screen, or refuses, say where to go by hand. Never crashes.
     */
    private fun open(intent: Intent, manualPathRes: Int) {
        try {
            startActivity(intent)
            return
        } catch (_: ActivityNotFoundException) { /* fall through to the manual path */
        } catch (_: SecurityException) { /* fall through to the manual path */ }
        AlertDialog.Builder(this).setMessage(getString(R.string.not_available, getString(manualPathRes))).setPositiveButton(R.string.btn_ok, null).show()
    }

    /** Back to the HQ website (the Trusted Web Activity). */
    private fun openHq() {
        try {
            startActivity(Intent().setClassName(this, TWA_LAUNCHER))
            finish()
        } catch (_: Exception) {
            Toast.makeText(this, R.string.open_hq_failed, Toast.LENGTH_LONG).show()
        }
    }

    // ---------- screen 1: disclosure and agreement ----------
    private fun showConsent() = page {
        text(getString(R.string.consent_title), 22f, heading = true, topDp = 0)
        text(getString(R.string.consent_body), 16f, topDp = 12)
        button(getString(R.string.consent_agree)) { store.setConsented(); showHome() }
        button(getString(R.string.consent_decline)) { Toast.makeText(this@ReaderActivity, R.string.consent_declined, Toast.LENGTH_LONG).show(); finish() }
        button(getString(R.string.btn_open_hq)) { openHq() }
    }

    // ---------- screen 2: main ----------
    private fun showHome() {
        checks.clear()
        val enabled = store.enabledBanks()
        val installed = NotificationFilter.installedBanks(catalog, ::isInstalled)
        val maker = Maker.detect(Build.MANUFACTURER, Build.BRAND)
        page {
            text(getString(R.string.reader_title), 22f, heading = true, topDp = 0)
            text(
                listOf(
                    getString(if (accessOn()) R.string.status_access_on else R.string.status_access_off),
                    getString(R.string.status_banks_on, enabled.count { id -> catalog.bankById(id) != null }),
                    getString(R.string.status_times, time(store.beatAt("connected")), time(store.beatAt("seen"))),
                    getString(R.string.status_no_internet),
                ).joinToString("\n"),
            )

            button(getString(R.string.btn_open_hq)) { openHq() }

            // banks
            text(getString(R.string.banks_title), 18f, heading = true, topDp = 20)
            if (installed.isEmpty()) {
                text(getString(R.string.banks_none, catalog.banks.joinToString(", ") { it.displayName }))
            }
            for (bank in catalog.banks) {
                val here = bank in installed
                Switch(this@ReaderActivity).apply {
                    text = if (bank.kind == "wallet") getString(R.string.bank_kind_wallet, bank.displayName) else bank.displayName
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
                    minHeight = dp(48)
                    isChecked = bank.id in enabled
                    isEnabled = here // a bank that is not on this phone cannot be switched on
                    setOnCheckedChangeListener { _, on -> store.setBank(bank.id, on) }
                }.also { addView(it) }
                text(getString(if (here) R.string.bank_installed else R.string.bank_not_installed), 14f, topDp = 0)
            }

            // access and setup
            text(getString(R.string.setup_title), 18f, heading = true, topDp = 20)
            button(getString(R.string.btn_access)) { open(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS), R.string.path_access) }
            button(getString(R.string.btn_restricted)) {
                open(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")), R.string.path_app_info)
            }
            button(getString(R.string.btn_battery)) { open(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS), R.string.path_battery) }
            text(getString(R.string.setup_restricted), 14f)
            val label = maker.label ?: getString(R.string.maker_label_plain)
            text(getString(R.string.setup_maker_header, label), 16f, heading = true)
            text(getString(stepsRes(maker)))
            text(getString(R.string.setup_general), 14f)

            // caught
            text(getString(R.string.caught_title), 18f, heading = true, topDp = 20)
            val caught = store.list()
            if (caught.isEmpty()) text(getString(R.string.caught_empty), 14f)
            for (c in caught) {
                CheckBox(this@ReaderActivity).apply {
                    text = "${time(c.at)}\n${c.title}\n${c.text}"
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
                    minHeight = dp(48)
                }.also { addView(it); checks.add(it to c) }
            }
            button(getString(R.string.btn_share)) { previewTicked() }

            // dropped
            text(getString(R.string.dropped_title), 18f, heading = true, topDp = 20)
            val dropped = store.dropped()
            if (dropped.isEmpty()) text(getString(R.string.dropped_empty), 14f)
            for (d in dropped) text(getString(R.string.dropped_row, time(d.at), d.verdict, d.rule), 14f, topDp = 2)

            // delete everything
            button(getString(R.string.btn_delete_all)) { confirmDelete() }.also { (it.layoutParams as LinearLayout.LayoutParams).topMargin = dp(24) }
        }
    }

    private fun stepsRes(m: Maker): Int = when (m) {
        Maker.SAMSUNG -> R.string.steps_samsung
        Maker.XIAOMI -> R.string.steps_xiaomi
        Maker.HUAWEI -> R.string.steps_huawei
        Maker.OPPO -> R.string.steps_oppo
        Maker.TECNO -> R.string.steps_tecno
        Maker.PLAIN -> R.string.steps_plain
    }

    /** Shows exactly what would be shared. Share and Cancel; nothing leaves the phone before Share is tapped. */
    private fun previewTicked() {
        val picked = checks.filter { it.first.isChecked }.map { it.second }
        if (picked.isEmpty()) return
        val body = NotificationFilter.shareText(picked.map { it.title to it.text })
        AlertDialog.Builder(this)
            .setTitle(R.string.share_title)
            .setMessage(getString(R.string.share_note) + "\n\n" + body)
            .setPositiveButton(R.string.share_ok) { _, _ ->
                startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, body), getString(R.string.share_chooser)))
            }
            .setNegativeButton(R.string.cancel, null)
            .show()
    }

    private fun confirmDelete() {
        AlertDialog.Builder(this)
            .setTitle(R.string.btn_delete_all)
            .setMessage(R.string.delete_message)
            .setPositiveButton(R.string.delete_confirm) { _, _ ->
                store.deleteAll()
                AlertDialog.Builder(this).setMessage(R.string.delete_done).setPositiveButton(R.string.btn_ok) { _, _ -> showConsent() }.setCancelable(false).show()
            }
            .setNegativeButton(R.string.cancel, null)
            .show()
    }
}
