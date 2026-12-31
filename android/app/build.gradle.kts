plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("com.chaquo.python")
}

// 界面和引擎代码由 scripts/package_common.py 放到这里，和 Windows 版、Mac 版是同一份
val shared = rootDir.resolve("../build/android")
val productVersion = rootDir.resolve("../VERSION").readText().trim()
val (major, minor, patch) = productVersion.split(".").map { it.toInt() }

// 统一使用根目录 VERSION。此前独立编号的 Android 包已经发到 1027000，
// 以统一版本首个构建为基准延续递增序列，避免老用户升级时被判降级。
val releaseNumber = major * 1_000_000 + minor * 1000 + patch
val androidBuild = 1_027_001 + (releaseNumber - 1_025_002)

android {
    namespace = "local.deepmind.query"
    compileSdk = 36
    buildFeatures { buildConfig = true }
    defaultConfig {
        applicationId = "io.github.kieranfinn.deepmindquery"
        minSdk = 26
        targetSdk = 36
        versionCode = (findProperty("versionCode") as String?)?.toInt() ?: androidBuild
        versionName = productVersion
        // 默认保留两种 ABI。单独给 arm64 手机打包时，Chaquopy 也只打入对应的扩展。
        ndk {
            abiFilters += if (project.findProperty("arm64Only") == "true") listOf("arm64-v8a")
                else listOf("arm64-v8a", "x86_64")
        }
    }
    sourceSets["main"].assets.srcDir(shared.resolve("assets"))
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    lint { abortOnError = true }
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
        allWarningsAsErrors.set(true)
    }
}

chaquopy {
    defaultConfig {
        version = "3.14"
        pip {
            // pydantic-core、greenlet 用 android/wheels.sh 为两种 ABI 编译。
            options("--find-links", shared.resolve("wheels").path, "--constraint", rootDir.resolve("../backend/requirements-lock.txt").path)
            install("-r", shared.resolve("requirements.txt").path)
        }
    }
    sourceSets.getByName("main") { srcDir(shared.resolve("backend")) }
}

dependencies {
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("androidx.webkit:webkit:1.13.0")
}
