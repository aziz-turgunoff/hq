package app.hq360

import android.app.Notification
import android.content.ComponentName
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification

/**
 * Sees every notification the phone posts, and looks at the PACKAGE NAME first. Only a bank that the user has switched
 * on, after the user agreed, is read. For anything else the notification's title and text are never touched: nothing is
 * read, logged or stored.
 */
class CatchService : NotificationListenerService() {
    override fun onNotificationPosted(sbn: StatusBarNotification) {
        val pkg = sbn.packageName ?: return
        val store = Store(this)
        if (!store.consented()) return // no agreement (or deleted everything): read nothing
        val catalog = Catalogs.get(this)
        val enabled = store.enabledBanks()
        if (catalog.enabledBankFor(pkg, enabled) == null) return // bank off or not a bank: dropped before it is opened
        store.beat("seen")
        var title = ""
        var body = ""
        val judgement = NotificationFilter.judge(pkg, catalog, enabled) {
            val extras = sbn.notification.extras
            title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString().orEmpty()
            body = (extras.getCharSequence(Notification.EXTRA_BIG_TEXT) ?: extras.getCharSequence(Notification.EXTRA_TEXT))?.toString().orEmpty()
            listOf(title, body).filter { it.isNotBlank() }.joinToString("\n")
        }
        if (judgement.verdict == Verdict.CATCH) store.add(Caught(sbn.postTime, title, body))
        else store.addDropped(Dropped(System.currentTimeMillis(), judgement.verdict.name, judgement.rule ?: "?")) // time and rule id, never the text
    }

    override fun onListenerConnected() {
        val store = Store(this)
        if (store.consented()) store.beat("connected")
    }

    override fun onListenerDisconnected() {
        // the system or a battery saver cut us off: ask to be bound again (API 24+)
        requestRebind(ComponentName(this, CatchService::class.java))
    }
}
