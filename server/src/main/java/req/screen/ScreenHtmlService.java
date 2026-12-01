package req.screen;

import java.io.ByteArrayInputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.SecureRandom;
import java.text.Normalizer;
import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.zip.ZipEntry;
import java.util.zip.ZipException;
import java.util.zip.ZipInputStream;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.util.unit.DataSize;
import org.springframework.web.multipart.MultipartFile;
import req.attachment.BlobStore;
import req.attachment.BlobStore.Received;
import req.auth.UserPrincipal;
import req.common.ApiErrorHandler;
import req.common.ApiException;
import req.item.ItemService;
import req.meta.ItemType;
import req.project.Permissions;

/**
 * 화면 HTML: the pages an LLM made of a screen, with their CSS, scripts and pictures, uploaded as files, a folder or a
 * zip. Each upload is a new version; the files keep their relative paths so the pages link to each other and to their
 * assets as they did on the maker's disk.
 */
@Service
public class ScreenHtmlService {

    static final int MAX_FILES = 2000;
    static final int MAX_PATH = 300;
    /** The types a screen's files may have, by extension; other files are left out and named back. */
    static final Map<String, String> TYPES = Map.ofEntries(
            Map.entry("html", "text/html"), Map.entry("htm", "text/html"),
            Map.entry("css", "text/css"), Map.entry("js", "text/javascript"), Map.entry("mjs", "text/javascript"),
            Map.entry("json", "application/json"), Map.entry("txt", "text/plain"), Map.entry("csv", "text/csv"),
            Map.entry("svg", "image/svg+xml"), Map.entry("png", "image/png"), Map.entry("jpg", "image/jpeg"),
            Map.entry("jpeg", "image/jpeg"), Map.entry("gif", "image/gif"), Map.entry("webp", "image/webp"),
            Map.entry("ico", "image/x-icon"), Map.entry("bmp", "image/bmp"),
            Map.entry("woff", "font/woff"), Map.entry("woff2", "font/woff2"), Map.entry("ttf", "font/ttf"), Map.entry("otf", "font/otf"),
            Map.entry("mp4", "video/mp4"), Map.entry("webm", "video/webm"));
    /** Zips made by Windows in Korean name their entries in CP949 without saying so. */
    private static final Charset KOREAN_ZIP = Charset.forName("MS949");
    private static final Logger log = LoggerFactory.getLogger(ScreenHtmlService.class);

    /** One version; {@code base} is where its files are served, {@code pages} its HTML files. */
    public record Version(int version, String base, String entry, List<String> pages, String uploadedBy, Instant uploadedAt, int files,
            long size) {}

    public record Versions(boolean canUpload, List<Version> versions) {}

    /** The new version, and the files left out because a screen does not use their type. */
    public record Uploaded(Version version, List<String> skipped) {}

    public record Served(Path path, String contentType) {}

    private record Incoming(String path, String contentType, Received blob) {}

    private final ScreenHtmlRepository repo;
    private final BlobStore blobs;
    private final ItemService items;
    private final Clock clock;
    private final TransactionTemplate tx;
    private final DataSize maxSize;
    private final SecureRandom random = new SecureRandom();

    public ScreenHtmlService(ScreenHtmlRepository repo, BlobStore blobs, ItemService items, Clock clock, PlatformTransactionManager txManager,
            @Value("${req.attachments.max-size:200MB}") DataSize maxSize) {
        this.repo = repo;
        this.blobs = blobs;
        this.items = items;
        this.clock = clock;
        this.tx = new TransactionTemplate(txManager);
        this.maxSize = maxSize;
    }

    /**
     * A new version of the screen's HTML from {@code files}: HTML and the files it uses, or zips of them. {@code paths}
     * gives each file's path inside the uploaded folder, in order; without it the file's own name is its path.
     */
    public Uploaded upload(UserPrincipal u, long itemId, List<MultipartFile> files, List<String> paths) {
        screen(itemId);
        if (!items.canRewrite(u, itemId)) throw Permissions.forbidden();
        Map<String, Incoming> in = new LinkedHashMap<>();
        List<String> skipped = new ArrayList<>();
        Budget budget = new Budget(maxSize.toBytes());
        try {
            for (int i = 0; i < files.size(); i++) {
                MultipartFile f = files.get(i);
                String name = paths != null && i < paths.size() && !paths.get(i).isBlank() ? paths.get(i) : f.getOriginalFilename();
                if (name != null && name.toLowerCase(Locale.ROOT).endsWith(".zip")) readZip(f, in, skipped, budget);
                else {
                    try {
                        take(name, f::getInputStream, in, skipped, budget);
                    } catch (IOException e) {
                        throw storeFailed(e);
                    }
                }
            }
            return store(u, itemId, in, skipped);
        } finally {
            in.values().forEach(x -> blobs.discard(x.blob()));
        }
    }

    /**
     * A new version from text files given whole, path to content, as an AI writes them through MCP: as {@link #upload}
     * of those files.
     */
    public Uploaded uploadTexts(UserPrincipal u, long itemId, Map<String, String> files) {
        screen(itemId);
        if (!items.canRewrite(u, itemId)) throw Permissions.forbidden();
        Map<String, Incoming> in = new LinkedHashMap<>();
        List<String> skipped = new ArrayList<>();
        Budget budget = new Budget(maxSize.toBytes());
        try {
            for (Map.Entry<String, String> f : files.entrySet()) {
                byte[] bytes = (f.getValue() == null ? "" : f.getValue()).getBytes(StandardCharsets.UTF_8);
                try {
                    take(f.getKey(), () -> new ByteArrayInputStream(bytes), in, skipped, budget);
                } catch (IOException e) {
                    throw storeFailed(e);
                }
            }
            return store(u, itemId, in, skipped);
        } finally {
            in.values().forEach(x -> blobs.discard(x.blob()));
        }
    }

    private Uploaded store(UserPrincipal u, long itemId, Map<String, Incoming> in, List<String> skipped) {
        List<Incoming> all = withoutCommonFolder(new ArrayList<>(in.values()));
        String entry = entry(all).orElseThrow(() -> new ApiException(HttpStatus.BAD_REQUEST, "NO_HTML",
                "HTML 파일이 없습니다. .html 파일이나 그것을 담은 zip을 올려 주세요."));
        Version v = tx.execute(status -> {
            repo.lockScreen(itemId);
            screen(itemId); // deleted meanwhile?
            Instant now = clock.instant();
            int version = repo.nextVersion(itemId);
            long id = repo.insertVersion(itemId, version, token(), entry, u.id(), now);
            for (Incoming x : all) {
                repo.touchBlob(x.blob().sha256(), x.blob().size(), now);
                repo.insertFile(id, x.path(), x.blob().sha256(), x.contentType(), x.blob().size());
                try {
                    blobs.keep(x.blob());
                } catch (IOException e) {
                    throw storeFailed(e);
                }
            }
            return versions(itemId).getFirst();
        });
        return new Uploaded(v, skipped);
    }

    public Versions list(UserPrincipal u, long itemId) {
        screen(itemId);
        return new Versions(items.canRewrite(u, itemId), versions(itemId));
    }

    /** A file of a version, by its token and path ({@code ""}: the page shown first). Empty for anything unknown. */
    public Optional<Served> open(String token, String path) {
        String p = path.isEmpty() ? repo.entry(token).orElse("") : clean(path).orElse("");
        if (p.isEmpty()) return Optional.empty();
        return repo.file(token, p).map(f -> new Served(blobs.path(f.sha256()), f.contentType()));
    }

    /** One file of a version: its path, type and size in bytes. */
    public record FileInfo(String path, String contentType, long size) {}

    /** The files of one version of the screen's HTML, in path order. */
    public List<FileInfo> files(long itemId, int version) {
        return repo.files(row(itemId, version).id());
    }

    /** The bytes of one file of a version ({@code ""}: its first page); empty when the version has no such file. */
    public Optional<byte[]> read(long itemId, int version, String path) {
        Optional<Served> f = open(row(itemId, version).token(), path == null ? "" : path);
        if (f.isEmpty()) return Optional.empty();
        try {
            return Optional.of(Files.readAllBytes(f.get().path()));
        } catch (IOException e) {
            log.error("Could not read a screen's HTML file", e);
            throw new ApiException(HttpStatus.INTERNAL_SERVER_ERROR, "READ_FAILED", "파일을 읽지 못했습니다.");
        }
    }

    /** The line diff of one file between two versions; a file only one of them has diffs against nothing. */
    public ScreenDiff.Result diff(long itemId, int from, int to, String path) {
        screen(itemId);
        String p = path == null || path.isBlank() ? row(itemId, to).entry() : clean(path).orElse("");
        String a = read(itemId, from, p).map(b -> new String(b, StandardCharsets.UTF_8)).orElse(null);
        String b = read(itemId, to, p).map(x -> new String(x, StandardCharsets.UTF_8)).orElse(null);
        if (a == null && b == null) throw new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "두 판 모두에 없는 파일입니다: " + p);
        return ScreenDiff.of(from, to, p, a, b);
    }

    private ScreenHtmlRepository.VersionRow row(long itemId, int version) {
        screen(itemId);
        return repo.versions(itemId).stream().filter(r -> r.version() == version).findFirst()
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "화면 HTML의 " + version + "판이 없습니다."));
    }

    private List<Version> versions(long itemId) {
        return repo.versions(itemId).stream()
                .map(r -> new Version(r.version(), "/screen-html/" + r.token() + "/", r.entry(), repo.pages(r.id()), r.uploadedBy(), r.uploadedAt(),
                        r.files(), r.size()))
                .toList();
    }

    private void readZip(MultipartFile f, Map<String, Incoming> in, List<String> skipped, Budget budget) {
        Map<String, Incoming> got = new LinkedHashMap<>();
        List<String> left = new ArrayList<>();
        long before = budget.left;
        boolean done = false;
        try {
            try {
                try {
                    readZip(f, StandardCharsets.UTF_8, got, left, budget);
                } catch (ZipException | IllegalArgumentException e) {
                    // Perhaps a name that is not UTF-8: a zip made by Windows in Korean. Read it again as one.
                    got.values().forEach(x -> blobs.discard(x.blob()));
                    got.clear();
                    left.clear();
                    budget.left = before;
                    readZip(f, KOREAN_ZIP, got, left, budget);
                }
            } catch (ZipException | IllegalArgumentException e) {
                throw new ApiException(HttpStatus.BAD_REQUEST, "BAD_ZIP", "zip 파일을 열 수 없습니다. 압축을 다시 해서 올려 주세요.");
            } catch (IOException e) {
                throw storeFailed(e);
            }
            for (Incoming x : got.values()) {
                if (in.size() >= MAX_FILES) throw tooLarge();
                Incoming old = in.put(x.path(), x);
                if (old != null) blobs.discard(old.blob());
            }
            skipped.addAll(left);
            done = true;
        } finally {
            if (!done) got.values().forEach(x -> blobs.discard(x.blob()));
        }
    }

    private void readZip(MultipartFile f, Charset names, Map<String, Incoming> in, List<String> skipped, Budget budget) throws IOException {
        try (ZipInputStream zip = new ZipInputStream(f.getInputStream(), names)) {
            ZipEntry e;
            while ((e = zip.getNextEntry()) != null) {
                if (e.isDirectory()) continue;
                InputStream entry = new FilterInputStream(zip) {
                    @Override
                    public void close() {
                        // the next entry follows in the same stream
                    }
                };
                take(e.getName(), () -> entry, in, skipped, budget);
            }
        }
    }

    private interface Source {
        InputStream open() throws IOException;
    }

    private void take(String name, Source source, Map<String, Incoming> in, List<String> skipped, Budget budget) throws IOException {
        Optional<String> path = clean(name);
        if (path.isEmpty()) return; // hidden files, Mac zip leftovers, a path that climbs out
        String type = TYPES.get(extension(path.get()));
        if (type == null) {
            skipped.add(path.get());
            return;
        }
        if (in.size() >= MAX_FILES) throw tooLarge();
        try (InputStream s = budget.wrap(source.open())) {
            Received r = blobs.receive(s);
            Incoming old = in.put(path.get(), new Incoming(path.get(), type, r));
            if (old != null) blobs.discard(old.blob());
        }
    }

    /** A folder's or a zip's own folder is not part of the paths: "screen/index.html" is "index.html". */
    private static List<Incoming> withoutCommonFolder(List<Incoming> all) {
        while (!all.isEmpty()) {
            String first = all.getFirst().path();
            int slash = first.indexOf('/');
            if (slash < 0) break;
            String folder = first.substring(0, slash + 1);
            if (!all.stream().allMatch(x -> x.path().startsWith(folder))) break;
            all = all.stream().map(x -> new Incoming(x.path().substring(folder.length()), x.contentType(), x.blob())).toList();
        }
        return all;
    }

    /** The page shown first: the shallowest index.html, else the shallowest page by name. */
    private static Optional<String> entry(List<Incoming> all) {
        return all.stream().filter(x -> x.contentType().equals("text/html")).map(Incoming::path)
                .min(Comparator.comparingInt((String p) -> p.split("/").length)
                        .thenComparing(p -> !p.substring(p.lastIndexOf('/') + 1).equalsIgnoreCase("index.html"))
                        .thenComparing(Comparator.naturalOrder()));
    }

    /** The path as stored: slashes, NFC (Mac names come decomposed), no empty, dot or hidden segments; empty if it climbs out. */
    static Optional<String> clean(String raw) {
        if (raw == null) return Optional.empty();
        List<String> parts = new ArrayList<>();
        for (String s : Normalizer.normalize(raw, Normalizer.Form.NFC).replace('\\', '/').split("/")) {
            if (s.isEmpty() || s.equals(".")) continue;
            if (s.equals("..") || s.startsWith(".") || s.equals("__MACOSX")) return Optional.empty();
            if (s.chars().anyMatch(c -> c < 0x20 || c == 0x7f)) return Optional.empty();
            parts.add(s);
        }
        String p = String.join("/", parts);
        return p.isEmpty() || p.length() > MAX_PATH ? Optional.empty() : Optional.of(p);
    }

    private static String extension(String path) {
        int dot = path.lastIndexOf('.');
        return dot < 0 || dot < path.lastIndexOf('/') ? "" : path.substring(dot + 1).toLowerCase(Locale.ROOT);
    }

    private void screen(long itemId) {
        var row = repo.item(itemId).filter(ScreenHtmlRepository.ScreenRow::live)
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "항목을 찾을 수 없습니다."));
        if (!row.type().equals(ItemType.SCREEN.name())) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "NOT_A_SCREEN", "화면에만 HTML을 올릴 수 있습니다.");
        }
    }

    private String token() {
        byte[] b = new byte[16];
        random.nextBytes(b);
        return HexFormat.of().formatHex(b);
    }

    private ApiException tooLarge() {
        return ApiErrorHandler.fileTooLarge(maxSize);
    }

    private static ApiException storeFailed(IOException e) {
        log.error("Could not store a screen's HTML", e);
        return new ApiException(HttpStatus.INTERNAL_SERVER_ERROR, "UPLOAD_FAILED", "파일을 저장하지 못했습니다. 다시 올려 주세요.");
    }

    /** The bytes all files of one upload may take unpacked, so that a small zip cannot fill the disk. */
    private final class Budget {
        private long left;

        Budget(long bytes) {
            this.left = bytes;
        }

        InputStream wrap(InputStream in) {
            return new FilterInputStream(in) {
                @Override
                public int read() throws IOException {
                    int b = super.read();
                    if (b >= 0) spend(1);
                    return b;
                }

                @Override
                public int read(byte[] buf, int off, int len) throws IOException {
                    int n = super.read(buf, off, len);
                    if (n > 0) spend(n);
                    return n;
                }
            };
        }

        private void spend(long n) {
            left -= n;
            if (left < 0) throw tooLarge();
        }
    }
}
