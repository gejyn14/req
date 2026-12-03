plugins {
    java
    alias(libs.plugins.spring.boot)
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
    implementation(platform(org.springframework.boot.gradle.plugin.SpringBootPlugin.BOM_COORDINATES))
    implementation("org.springframework.boot:spring-boot-starter-webmvc")
    implementation("org.springframework.boot:spring-boot-starter-jdbc")
    implementation("org.springframework.boot:spring-boot-starter-flyway")
    implementation("org.springframework.boot:spring-boot-starter-actuator")
    implementation("org.springframework.boot:spring-boot-starter-security")
    implementation("org.springframework.boot:spring-boot-starter-validation")
    implementation("org.springframework.boot:spring-boot-starter-websocket")
    implementation("org.dhatim:fastexcel:0.20.3")
    implementation("org.dhatim:fastexcel-reader:0.20.3")
    implementation("org.apache.poi:poi-ooxml:5.5.1")
    implementation("org.flywaydb:flyway-database-postgresql")
    runtimeOnly("org.postgresql:postgresql")

    testImplementation("org.springframework.boot:spring-boot-starter-test")
    testImplementation("org.springframework.boot:spring-boot-starter-webmvc-test")
    testImplementation("org.springframework.boot:spring-boot-starter-security-test")
    testImplementation("org.springframework.boot:spring-boot-testcontainers")
    testImplementation("org.testcontainers:testcontainers-postgresql")
    testRuntimeOnly("org.junit.platform:junit-platform-launcher")
}

tasks.test {
    useJUnitPlatform()
    // The PostgreSQL image of the integration tests (default postgres:16, TestcontainersConfig). To run the suite on
    // another major: -PtestPostgresImage=<image>, pinned by digest to an image at least 14 days old.
    (findProperty("testPostgresImage") as String?)?.let { systemProperty("req.test.postgres-image", it) }
}

val buildId: String = (findProperty("buildId") as String?) ?: "${project.version}-${System.currentTimeMillis()}"
val webDir = rootProject.layout.projectDirectory.dir("web")

springBoot {
    buildInfo {
        properties {
            additional.put("id", buildId)
        }
    }
}

val webBuild by tasks.registering(Exec::class) {
    group = "build"
    description = "Installs npm dependencies when the lockfile changed and builds the web app."
    workingDir = webDir.asFile
    inputs.files(webDir.file("package.json"), webDir.file("package-lock.json"), webDir.file("vite.config.ts"),
        webDir.file("index.html"), webDir.file("tsconfig.json"))
    inputs.dir(webDir.dir("src"))
    inputs.property("buildId", buildId)
    outputs.dir(webDir.dir("dist"))
    environment("VITE_BUILD_ID", buildId)
    val npm = if (System.getProperty("os.name").lowercase().contains("windows")) "npm.cmd" else "npm"
    commandLine(npm, "run", "build")
    doFirst {
        val lock = webDir.file("package-lock.json").asFile
        val stamp = webDir.dir("node_modules").file(".lock-stamp").asFile
        if (!stamp.exists() || stamp.readText() != lock.readText()) {
            providers.exec {
                workingDir = webDir.asFile
                commandLine(npm, "ci")
            }.result.get().assertNormalExitValue()
            stamp.writeText(lock.readText())
        }
    }
}

tasks.bootJar {
    dependsOn(webBuild)
    from(webDir.dir("dist")) {
        into("BOOT-INF/classes/static")
    }
}
