buildscript { dependencies { classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:2.5.0") } }

plugins {
    id("com.android.application") version "9.5.3"
    id("org.jetbrains.kotlin.plugin.compose") version "2.5.0"
}

android {
    namespace = "io.github.ramencoding.lampo"
    compileSdk = 37
    ndkVersion = "27.1.12297006" // toglie i simboli di debug dal motore LNC
    defaultConfig {
        // Diverso dalla prima Lampo per Android (LNC + NWC): le due possono stare sullo stesso telefono.
        applicationId = "io.github.ramencoding.lampo.nwc"
        minSdk = 30
        targetSdk = 36
        versionCode = 4
        versionName = "1.2.1"
    }
    buildFeatures { compose = true }
    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.getByName("debug")
        }
    }
    // Un APK per tipo di processore: il motore LNC pesa e ne serve uno solo. Dentro sta compresso.
    splits { abi { isEnable = true; reset(); include("arm64-v8a", "armeabi-v7a") } }
    packaging { jniLibs.useLegacyPackaging = true }
    packaging { resources.excludes += listOf("META-INF/**", "kotlin/**", "**.txt", "**.bin") }
    androidResources { localeFilters += "it" }
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2026.09.00"))
    implementation("androidx.compose.material3:material3")
    implementation("androidx.activity:activity-compose:1.13.1")
    implementation("com.squareup.okhttp3:okhttp:5.5.1") // relay Nostr e indirizzi Lightning
    implementation("fr.acinq.secp256k1:secp256k1-kmp-jni-android:0.26.0") // firme e chiavi Nostr
    implementation(files("libs/lnc-mobile.aar")) // motore LNC ufficiale (Lightning Labs v0.3.2-alpha), lo stesso della versione iOS
    implementation("com.google.zxing:core:3.6.0") // legge e disegna i QR
    implementation("androidx.camera:camera-camera2:1.7.0")
    implementation("androidx.camera:camera-lifecycle:1.7.0")
    implementation("androidx.camera:camera-compose:1.7.0")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20261213")
    testImplementation("org.conscrypt:conscrypt-openjdk-uber:2.10.0") // la stessa crittografia di Android
    testImplementation("fr.acinq.secp256k1:secp256k1-kmp-jni-jvm:0.26.0")
    testImplementation("com.squareup.okhttp3:mockwebserver3:5.5.1")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.10.2")
}

// Nei test sul computer serve la libreria nativa del computer, non quella del telefono.
configurations.matching { it.name.endsWith("UnitTestRuntimeClasspath") }.configureEach { exclude(module = "secp256k1-kmp-jni-android") }
