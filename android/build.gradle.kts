plugins {
    // AGP 9 has built-in Kotlin: the org.jetbrains.kotlin.android plugin must NOT be applied (Google's "Migrate to built-in Kotlin").
    // Kotlin comes from AGP's own default (2.2.10 for AGP 9.0 to 9.5 per that page): no separate Kotlin version to pin.
    id("com.android.application") version "9.5.3" apply false
}
