plugins {
    application
}

java {
    toolchain {
        languageVersion = JavaLanguageVersion.of(25)
    }
}

repositories {
    mavenCentral()
}

dependencies {
    // Jackson 3 at the version the server resolves: the same Spring Boot BOM, nothing the server does not already fetch.
    implementation(platform(org.springframework.boot.gradle.plugin.SpringBootPlugin.BOM_COORDINATES))
    implementation("tools.jackson.core:jackson-databind")
}

application {
    mainClass = "req.loadtest.LoadTest"
    applicationDefaultJvmArgs = listOf("-Xmx2g")
}
