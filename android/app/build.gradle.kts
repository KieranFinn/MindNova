plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("com.chaquo.python")
}

// 界面和引擎代码由 scripts/package_common.py 放到这里，和 Windows 版、Mac 版是同一份
val shared = rootDir.resolve("../build/android")

android {
    namespace = "local.deepmind.query"
    compileSdk = 36
    defaultConfig {
        applicationId = "io.github.kieranfinn.deepmindquery"
        minSdk = 26
        targetSdk = 36
        versionCode = (findProperty("versionCode") as String?)?.toInt() ?: 1
        versionName = rootDir.resolve("../VERSION").readText().trim()
        // 真手机是 arm64；x86_64 给电脑上的模拟器
        ndk { abiFilters += listOf("arm64-v8a", "x86_64") }
    }
    sourceSets["main"].assets.srcDir(shared.resolve("assets"))
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17"; allWarningsAsErrors = true }
    lint { abortOnError = true; checkReleaseBuilds = false }
}

chaquopy {
    defaultConfig {
        version = "3.14"
        pip {
            // pydantic-core、jiter、greenlet 没有现成的安卓版，由 android/wheels.sh 编译
            options("--find-links", shared.resolve("wheels").path, "--constraint", rootDir.resolve("../backend/requirements-lock.txt").path)
            for (name in listOf(
                "aiosqlite", "anyio", "fastapi", "greenlet", "openai", "pydantic", "pydantic-settings",
                "sqlalchemy", "sse-starlette", "uvicorn",
            )) install(name)
        }
    }
    sourceSets.getByName("main") { srcDir(shared.resolve("backend")) }
}

dependencies {
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("androidx.webkit:webkit:1.13.0")
}
