import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.time.Duration
import java.util.HexFormat
import java.util.zip.GZIPInputStream
import javax.inject.Inject
import org.springframework.boot.gradle.tasks.bundling.BootJar

buildscript {
    dependencies {
        constraints {
            // Spring Boot's Gradle plugin brings commons-compress 1.27.1 and with it commons-lang3 3.16.0, which has a
            // CVE. The build tools carried into the airgap must scan clean too.
            classpath("org.apache.commons:commons-lang3:3.21.0")
        }
    }
}

plugins {
    alias(libs.plugins.spring.boot) apply false
}

allprojects {
    group = "req"
    version = "0.1.0"
}

evaluationDependsOn(":server") // the bundles take its bootJar

/**
 * Downloads [url] once into [target] and fails unless its SHA-256 is [sha256]. A cached file is hashed again on every
 * run and fetched anew when it no longer matches; a download that does not match is deleted, never kept.
 */
abstract class DownloadVerified : DefaultTask() {
    @get:Input abstract val url: Property<String>
    @get:Input abstract val sha256: Property<String>
    @get:OutputFile abstract val target: RegularFileProperty

    @TaskAction
    fun download() {
        val file = target.get().asFile.toPath()
        val expected = sha256.get().lowercase()
        if (Files.isRegularFile(file) && sha256Of(file) == expected) return
        Files.createDirectories(file.parent)
        val part = file.resolveSibling("${file.fileName}.part")
        logger.lifecycle("Downloading ${url.get()}")
        val client = HttpClient.newBuilder().followRedirects(HttpClient.Redirect.NORMAL).connectTimeout(Duration.ofSeconds(30)).build()
        val request = HttpRequest.newBuilder(URI.create(url.get())).timeout(Duration.ofMinutes(15)).build()
        val response = client.send(request, HttpResponse.BodyHandlers.ofFile(part))
        if (response.statusCode() != 200) {
            Files.deleteIfExists(part)
            throw GradleException("GET ${url.get()} answered HTTP ${response.statusCode()}")
        }
        val actual = sha256Of(part)
        if (actual != expected) {
            Files.deleteIfExists(part)
            throw GradleException("SHA-256 mismatch for ${url.get()}\n  expected $expected\n  actual   $actual")
        }
        Files.move(part, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
    }

    private fun sha256Of(file: Path): String {
        val md = MessageDigest.getInstance("SHA-256")
        Files.newInputStream(file).use { input ->
            val buf = ByteArray(1 shl 16)
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                md.update(buf, 0, n)
            }
        }
        return HexFormat.of().formatHex(md.digest())
    }
}

val jreCache = File(gradle.gradleUserHomeDir, "req-jre")

fun downloadJre(taskName: String, os: String) = tasks.register<DownloadVerified>(taskName) {
    group = "distribution"
    description = "Downloads the Temurin 25 JRE for $os x64 into ~/.gradle/req-jre/ and verifies its SHA-256."
    val jreUrl = providers.gradleProperty("jre.$os.url")
    url = jreUrl
    sha256 = providers.gradleProperty("jre.$os.sha256")
    target = layout.file(jreUrl.map { File(jreCache, it.substringAfterLast('/')) })
}

val downloadJreLinux = downloadJre("downloadJreLinux", "linux")
val downloadJreWindows = downloadJre("downloadJreWindows", "windows")

/** Fails, listing each hit, when the built web app names an http(s) URL that is not exactly one on [allowed]. */
abstract class CheckNoExternalUrls : DefaultTask() {
    @get:InputDirectory @get:PathSensitive(PathSensitivity.RELATIVE) abstract val dir: DirectoryProperty
    @get:Input abstract val allowed: SetProperty<String>

    @TaskAction
    fun check() {
        val root = dir.get().asFile
        val url = Regex("""https?://[^\s"'`<>()\\]+""")
        val hits = sortedSetOf<String>()
        root.walkTopDown().filter { it.isFile }.forEach { f ->
            val text = f.readText()
            url.findAll(text).filterNot { passes(it, text) }
                .forEach { hits += "${f.relativeTo(root).invariantSeparatorsPath}: ${it.value}" }
        }
        if (hits.isNotEmpty()) {
            throw GradleException("The web app names URLs outside the allowlist (it must never reach the internet):\n"
                + hits.joinToString("\n") { "  $it" })
        }
    }

    /**
     * An entry with a path passes with sentence punctuation after it (error text ends "…picking-a-router."): what follows
     * a path cannot change the host. An entry that is only an origin passes only as a whole quoted string, so
     * `"http://localhost:".concat(port)` or `"http://localhost\x3a…"` does not.
     */
    private fun passes(match: MatchResult, text: String): Boolean {
        val hit = match.value.trimEnd('.', ',', ';', ':')
        if (hit !in allowed.get()) return false
        // A template literal such as https://${e}flow.dev/… is no URI; on the list, it was read with its path.
        val path = runCatching { java.net.URI(hit).rawPath }.getOrElse { hit }
        if (!path.isNullOrEmpty()) return true
        val quote = text.getOrNull(match.range.first - 1)
        return hit == match.value && quote in listOf('"', '\'', '`') && text.getOrNull(match.range.last + 1) == quote
    }
}

val checkNoExternalUrls = tasks.register<CheckNoExternalUrls>("checkNoExternalUrls") {
    group = "verification"
    description = "Scans web/dist for http(s) URLs that are not on the allowlist."
    dependsOn(":server:webBuild")
    dir = layout.projectDirectory.dir("web/dist")
    // A hit passes only when it is exactly one of these (sentence punctuation after a path aside, see passes), so a longer
    // URL on the same host still fails. Each one beyond the three XML namespaces was read in the bundle and is never requested.
    allowed = setOf(
        "http://www.w3.org/2000/svg",
        "http://www.w3.org/1999/xlink",
        "http://www.w3.org/XML/1998/namespace",
        // react-dom: the MathML namespace name, compared and passed to createElementNS like the SVG one
        "http://www.w3.org/1998/Math/MathML",
        // react-router: the base new URL() parses against when there is no window; in a browser the page's origin replaces
        // it. Only the whole quoted literal "http://localhost" passes.
        "http://localhost",
        // react, react-dom: the link inside minified error messages ("Minified React error #…; visit …")
        "https://react.dev/errors/",
        // react-router: the text of its "must be used within a data router" error
        "https://reactrouter.com/en/main/routers/picking-a-router",
        // react-router: the text of its "browser does not support the URLSearchParams API" error
        "https://github.com/ungap/url-search-params",
        // prosemirror-model: the text of its "Only non-generatable nodes … in a required position" schema error
        "https://prosemirror.net/docs/guide/#generatable",
        // yjs: the text of its console error when a second copy of Yjs is loaded
        "https://github.com/yjs/yjs/issues/438",
        // @tiptap/extension-collaboration-caret: the text of its console warnings about deprecated options
        "https://tiptap.dev/api/extensions/collaboration-caret",
        // marked (the lexer @tiptap/markdown brings): the text it appends to its own errors ("Please report this to …")
        "https://github.com/markedjs/marked",
        // d3-selection (under @xyflow/react): the XHTML and xmlns namespace names, beside the SVG and XLink ones above
        "http://www.w3.org/1999/xhtml",
        "http://www.w3.org/2000/xmlns/",
        // @xyflow/react: the help link at the end of its error 001 text, and the name it gives its dev warnings (a no-op in
        // the production build)
        "https://\${e}flow.dev/error#001",
        "https://reactflow.dev/",
        // @xyflow/react: the attribution link, drawn only without proOptions.hideAttribution; the canvas always sets it
        "https://reactflow.dev?utm_source=attribution",
    )
}

// ---- Offline bundles: everything the airgapped site needs except PostgreSQL (docs: dist/docs/INSTALL.md).

/**
 * Unpacks a JRE archive (.tar.gz or .zip) into [into] without its one top folder. Gradle's tarTree hands each symbolic
 * link over as an empty file (the Linux JRE links legal/<module>/LICENSE and the like to legal/java.base/), so each of
 * those gets the bytes and mode of the file it links to; Gradle's Tar cannot hold links anyway.
 */
abstract class UnpackJre @Inject constructor(
    private val fs: FileSystemOperations,
    private val archives: ArchiveOperations,
) : DefaultTask() {
    @get:InputFile @get:PathSensitive(PathSensitivity.NONE) abstract val archive: RegularFileProperty
    @get:OutputDirectory abstract val into: DirectoryProperty

    @TaskAction
    fun unpack() {
        val file = archive.get().asFile
        val tar = !file.name.endsWith(".zip")
        val dir = into.get().asFile.toPath()
        fs.delete { delete(dir) } // a sync cannot overwrite the JRE's read-only files of a previous run
        fs.copy {
            from(if (tar) archives.tarTree(file) else archives.zipTree(file)) {
                eachFile { relativePath = RelativePath(true, *relativePath.segments.drop(1).toTypedArray()) }
                includeEmptyDirs = false
            }
            into(dir)
        }
        if (!tar) return
        val links = symbolicLinks(file)
        links.forEach { (link, target) ->
            val path = dir.resolve(link)
            val linked = path.resolveSibling(target).normalize()
            if (target.startsWith("/") || !linked.startsWith(dir) || !Files.isRegularFile(linked)
                || links.containsKey(dir.relativize(linked).joinToString("/"))) {
                throw GradleException("Unexpected symbolic link in $file: $link -> $target")
            }
            Files.copy(linked, path, StandardCopyOption.REPLACE_EXISTING)
            if ("posix" in path.fileSystem.supportedFileAttributeViews()) {
                Files.setPosixFilePermissions(path, Files.getPosixFilePermissions(linked))
            }
        }
    }

    /** Link path (top folder stripped) to target, from the tar headers; entries other than files, folders and links fail. */
    private fun symbolicLinks(tgz: File): Map<String, String> {
        val links = linkedMapOf<String, String>()
        GZIPInputStream(tgz.inputStream().buffered()).use { input ->
            val h = ByteArray(512)
            while (input.readNBytes(h, 0, 512) == 512 && h.any { it != 0.toByte() }) {
                fun text(from: Int, len: Int) = String(h, from, len, Charsets.UTF_8).substringBefore('\u0000')
                val type = h[156].toInt().toChar()
                if (type !in "\u0000025") throw GradleException("Unexpected tar entry type '$type' in $tgz")
                val prefix = if (text(257, 6) == "ustar") text(345, 155) else "" // POSIX ustar splits long names
                val name = if (prefix.isEmpty()) text(0, 100) else "$prefix/${text(0, 100)}"
                if (type == '2') links[name.substringAfter('/')] = text(157, 100)
                input.skipNBytes((text(124, 12).trim().ifEmpty { "0" }.toLong(8) + 511) / 512 * 512)
            }
        }
        return links
    }
}

fun unpackJre(taskName: String, os: String, download: TaskProvider<DownloadVerified>) = tasks.register<UnpackJre>(taskName) {
    description = "Unpacks the $os JRE into build/jre/$os for the bundle."
    archive = download.flatMap { it.target }
    into = layout.buildDirectory.dir("jre/$os")
}

val unpackJreLinux = unpackJre("unpackJreLinux", "linux", downloadJreLinux)
val unpackJreWindows = unpackJre("unpackJreWindows", "windows", downloadJreWindows)

val serverJar = project(":server").tasks.named<BootJar>("bootJar").flatMap { it.archiveFile }
val distDir = layout.buildDirectory.dir("dist")

/** data/ and logs/ go into the bundles empty; Git cannot hold empty folders, so they are made here. */
val bundleSkeleton = tasks.register("bundleSkeleton") {
    val root = layout.buildDirectory.dir("bundle-skeleton")
    outputs.dir(root)
    doLast { listOf("data", "logs").forEach { root.get().dir(it).asFile.mkdirs() } }
}

// The layout both bundles share under req/. scripts picks the .sh or the .cmd files of dist/bin.
fun CopySpec.bundleLayout(jre: TaskProvider<UnpackJre>, scripts: String) {
    into("req") {
        from(serverJar) { into("app"); rename { "req.jar" } }
        from(jre) { into("runtime") }
        from("dist/bin") { into("bin"); include(scripts); filePermissions { unix("rwxr-xr-x") } }
        from("dist/config") {
            into("config")
            // It will hold the DB password: only its owner reads it (INSTALL §5 chowns it to the service user).
            filesMatching("application.yml") { permissions { unix("rw-------") } }
        }
        from("dist/docs") { into("docs") }
        from(bundleSkeleton)
    }
}

val bundleLinux = tasks.register<Tar>("bundleLinux") {
    group = "distribution"
    description = "Builds build/dist/req-<version>-linux-x64.tar.gz: server, Temurin JRE, scripts, config, install guide."
    dependsOn(checkNoExternalUrls)
    compression = Compression.GZIP
    useFileSystemPermissions() // the JRE's executables keep their mode; the scripts get theirs below
    archiveFileName = "req-${project.version}-linux-x64.tar.gz"
    destinationDirectory = distDir
    bundleLayout(unpackJreLinux, "*.sh")
}

val bundleWindows = tasks.register<Zip>("bundleWindows") {
    group = "distribution"
    description = "Builds build/dist/req-<version>-windows-x64.zip: server, Temurin JRE, scripts, config, install guide."
    dependsOn(checkNoExternalUrls)
    archiveFileName = "req-${project.version}-windows-x64.zip"
    destinationDirectory = distDir
    bundleLayout(unpackJreWindows, "*.cmd")
}

/** Every file carried into the airgap must be under 150MB. */
val checkBundleSize = tasks.register("checkBundleSize") {
    group = "verification"
    description = "Fails if any file in build/dist is 157,286,400 bytes (150MB) or larger."
    mustRunAfter(bundleLinux, bundleWindows)
    val dir = distDir
    doLast {
        val limit = 157_286_400L
        val files = dir.get().asFile.walkTopDown().filter { it.isFile }.toList()
        files.forEach { logger.lifecycle("%,15d  %s".format(it.length(), it.name)) }
        val big = files.filter { it.length() >= limit }
        if (big.isNotEmpty()) {
            throw GradleException("Files of 150MB or more cannot go into the airgap:\n"
                + big.joinToString("\n") { "  ${it.name}: %,d bytes".format(it.length()) })
        }
    }
}

tasks.register("bundle") {
    group = "distribution"
    description = "Builds the Linux and Windows offline bundles, then checks their size."
    dependsOn(bundleLinux, bundleWindows, checkBundleSize)
}

// ---- Container images for an RHEL VM, carried in through Harbor (docs: the first chapter of dist/docs/INSTALL.md).

tasks.register<Exec>("images") {
    group = "distribution"
    description = "Builds the req and req-db images (linux/amd64), scans them with Trivy and writes build/dist/images for Harbor."
    dependsOn(checkNoExternalUrls)
    inputs.file(serverJar)
    val jar = serverJar
    doFirst { environment("REQ_JAR", jar.get().asFile.absolutePath) }
    commandLine("scripts/build-images.sh", "--tag", project.version.toString())
}
