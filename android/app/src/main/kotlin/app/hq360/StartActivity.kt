package app.hq360

import android.app.Activity
import android.content.Intent
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.graphics.drawable.Icon
import android.os.Bundle

/** The class name of the Trusted Web Activity launcher (from androidbrowserhelper). It opens the HQ website. */
const val TWA_LAUNCHER = "com.google.androidbrowserhelper.trusted.LauncherActivity"

/**
 * The ONE launcher icon of HQ360. It needs no website to work:
 *  - the very first start opens the reader screen (with an "Open HQ" button on it), so the reader can be reached even when
 *    the website has no row for it;
 *  - every later start goes straight to the HQ website (the Trusted Web Activity);
 *  - on every start it publishes the long-press shortcut "Read payments", built from this app's own class, so it works with
 *    any applicationId (nothing is written in text).
 * It shows nothing itself and finishes at once.
 */
class StartActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        publishShortcut()
        val store = Store(this)
        val first = !store.firstStartDone()
        if (first) store.setFirstStartDone()
        val reader = Intent(this, ReaderActivity::class.java)
        val target = if (first) reader else Intent().setClassName(this, TWA_LAUNCHER)
        try {
            startActivity(target)
        } catch (_: Exception) {
            // the website part could not start: the reader is the safe place to land
            try { startActivity(reader) } catch (_: Exception) { /* nothing more to do */ }
        }
        finish()
    }

    private fun publishShortcut() {
        try {
            val manager = getSystemService(ShortcutManager::class.java) ?: return
            val intent = Intent(this, ReaderActivity::class.java).setAction(Intent.ACTION_VIEW)
            val info = ShortcutInfo.Builder(this, "read_payments")
                .setShortLabel(getString(R.string.shortcut_short))
                .setLongLabel(getString(R.string.shortcut_long))
                .setIcon(Icon.createWithResource(this, R.mipmap.ic_launcher))
                .setIntent(intent)
                .build()
            manager.dynamicShortcuts = listOf(info)
        } catch (_: Exception) {
            // a shortcut is a convenience: never block the start for it
        }
    }
}
