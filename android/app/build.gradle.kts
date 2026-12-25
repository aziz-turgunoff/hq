plugins {
    id("com.android.application")
}

val appId = providers.gradleProperty("hq360ApplicationId").get() // see gradle.properties: DECIDE BEFORE THE STORE
val webOrigin = providers.gradleProperty("hq360WebOrigin").get()
val startPath = providers.gradleProperty("hq360StartPath").get()

android {
    namespace = "app.hq360" // code package only; the store identity is applicationId below
    compileSdk = 36 // platform android-36 and build-tools 36.0.0 are on GitHub's ubuntu-24.04 image (checked in its readme)
    defaultConfig {
        applicationId = appId
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "0.1-test"
        // The page learns it runs inside the app from these two query parameters (and stores them for the session).
        manifestPlaceholders["hqStartUrl"] = "$webOrigin$startPath?app=android&pkg=$appId"
        // Digital Asset Links statement for the app-to-site direction.
        resValue("string", "asset_statements", "[{\\\"relation\\\": [\\\"delegate_permission/common.handle_all_urls\\\"], \\\"target\\\": {\\\"namespace\\\": \\\"web\\\", \\\"site\\\": \\\"$webOrigin\\\"}}]")
    }
    buildFeatures { resValues = true } // AGP 9 turns generated resource values off by default; asset_statements is one
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
}

dependencies {
    // Trusted Web Activity launcher. Apache-2.0 in the repository, the LICENSE file and the Maven POM (checked 25 Dec 2026).
    implementation("com.google.androidbrowserhelper:androidbrowserhelper:2.8.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20261213") // the Android JSON classes are stubs in unit tests; the real library is used there
}
