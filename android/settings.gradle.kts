// Versions below were read from the official pages on 25 Dec 2026 (see DESIGN.md, "Versions"). Not yet built.
pluginManagement { repositories { google(); mavenCentral(); gradlePluginPortal() } }
dependencyResolutionManagement { repositories { google(); mavenCentral() } }
rootProject.name = "hq360-android"
include(":app")
