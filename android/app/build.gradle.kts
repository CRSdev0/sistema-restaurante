plugins { id("com.android.application"); id("org.jetbrains.kotlin.android") }
android {
    namespace = "cl.restaurante.meseros"
    compileSdk = 34
    defaultConfig { applicationId = "cl.restaurante.meseros"; minSdk = 26; targetSdk = 34; versionCode = 1; versionName = "0.1" }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
}
dependencies {
    implementation("androidx.core:core:1.13.1")
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")
    implementation("com.google.zxing:core:3.5.3")
}
