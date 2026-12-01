package req.screen;

import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.core.io.ClassPathResource;
import org.springframework.core.io.FileSystemResource;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.servlet.support.ServletUriComponentsBuilder;
import org.springframework.web.util.UriUtils;
import req.auth.UserPrincipal;

@RestController
public class ScreenHtmlController {

    private static final Pattern TOKEN = Pattern.compile("[0-9a-f]{32}");
    private static final Pattern HEAD = Pattern.compile("<head(\\s[^>]*)?>", Pattern.CASE_INSENSITIVE);

    private final ScreenHtmlService screens;
    /** Put into every page: tells the screen page which page is showing (screen-frame.js). */
    private final byte[] frameScript;

    ScreenHtmlController(ScreenHtmlService screens) throws IOException {
        this.screens = screens;
        String js = new ClassPathResource("screen-frame.js").getContentAsString(StandardCharsets.UTF_8);
        this.frameScript = ("<script>" + js + "</script>").getBytes(StandardCharsets.UTF_8);
    }

    /** A new version from files ({@code path}: each one's path in its folder, in order) or zips. */
    @PostMapping(value = "/api/items/{id}/screen-html", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    ScreenHtmlService.Uploaded upload(UserPrincipal u, @PathVariable long id, @RequestParam("file") List<MultipartFile> files,
            @RequestParam(value = "path", required = false) List<String> paths) {
        return screens.upload(u, id, files, paths);
    }

    /** Newest first. */
    @GetMapping("/api/items/{id}/screen-html")
    ScreenHtmlService.Versions list(UserPrincipal u, @PathVariable long id) {
        return screens.list(u, id);
    }

    /** The line diff of one file ({@code path}; blank: the newer version's first page) between two versions. */
    @GetMapping("/api/items/{id}/screen-html/diff")
    ScreenDiff.Result diff(@PathVariable long id, @RequestParam int from, @RequestParam int to,
            @RequestParam(value = "path", required = false) String path) {
        return screens.diff(id, from, to, path);
    }

    /**
     * A file of a version, to anyone holding its path: the frame that shows it is sandboxed, so it has no origin and
     * sends no session. The sandbox comes with the file too, so opened on its own it still cannot reach req, and it may
     * load nothing from outside its own version.
     */
    @GetMapping("/screen-html/{token}/**")
    ResponseEntity<?> file(@PathVariable String token, HttpServletRequest req) throws IOException {
        if (!TOKEN.matcher(token).matches()) return ResponseEntity.notFound().build();
        String prefix = req.getContextPath() + "/screen-html/" + token + "/";
        String uri = req.getRequestURI();
        if (!uri.startsWith(prefix)) return ResponseEntity.status(HttpStatus.FOUND).header(HttpHeaders.LOCATION, prefix).build();
        String path = UriUtils.decode(uri.substring(prefix.length()), StandardCharsets.UTF_8);
        var served = screens.open(token, path);
        if (served.isEmpty() || !Files.isRegularFile(served.get().path())) return ResponseEntity.notFound().build();
        String base = ServletUriComponentsBuilder.fromContextPath(req).path("/screen-html/" + token + "/").toUriString();
        var ok = ResponseEntity.ok()
                .header("Content-Security-Policy", policy(base))
                .header("X-Content-Type-Options", "nosniff")
                .header("Referrer-Policy", "no-referrer")
                // A page's script may fetch its own JSON; its sandbox gives it no origin, so that is a cross-origin read.
                .header("Access-Control-Allow-Origin", "*")
                .header(HttpHeaders.CACHE_CONTROL, "private, max-age=31536000, immutable");
        String type = served.get().contentType();
        if (!type.equals("text/html")) return ok.contentType(MediaType.parseMediaType(type)).body(new FileSystemResource(served.get().path()));
        byte[] page = Files.readAllBytes(served.get().path());
        return ok.contentType(MediaType.parseMediaType(utf8(page) ? "text/html;charset=UTF-8" : "text/html")).body(withFrameScript(page));
    }

    private static String policy(String base) {
        return String.join("; ",
                "sandbox allow-scripts allow-forms allow-modals allow-popups allow-downloads",
                "default-src 'none'",
                "script-src " + base + " 'unsafe-inline' 'unsafe-eval'",
                "style-src " + base + " 'unsafe-inline'",
                "img-src " + base + " data: blob:",
                "font-src " + base + " data:",
                "media-src " + base + " data: blob:",
                "connect-src " + base,
                "frame-src " + base,
                "form-action 'none'",
                "base-uri 'none'",
                "frame-ancestors 'self'");
    }

    /** The script right after {@code <head>}, or first of all where a page has none. Its text is ASCII, safe in any encoding. */
    private byte[] withFrameScript(byte[] page) {
        // Latin-1 maps bytes one to one, so the match's offset is a byte offset whatever the page's encoding.
        Matcher m = HEAD.matcher(new String(page, StandardCharsets.ISO_8859_1));
        int at = m.find() ? m.end() : 0;
        byte[] out = new byte[page.length + frameScript.length];
        System.arraycopy(page, 0, out, 0, at);
        System.arraycopy(frameScript, 0, out, at, frameScript.length);
        System.arraycopy(page, at, out, at + frameScript.length, page.length - at);
        return out;
    }

    /** UTF-8 pages get it said in the header; others keep their own meta charset, which a header would override. */
    private static boolean utf8(byte[] page) {
        try {
            StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(page));
            return !new String(page, 0, Math.min(page.length, 1024), StandardCharsets.ISO_8859_1).toLowerCase(Locale.ROOT)
                    .matches("(?s).*charset\\s*=\\s*[\"']?(euc-kr|ks_c_5601|cp949|ms949).*");
        } catch (CharacterCodingException e) {
            return false;
        }
    }
}
