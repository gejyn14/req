package req.excel;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import req.auth.UserPrincipal;
import req.common.ApiException;

/**
 * Uploaded workbooks waiting to be imported, at {@code <req.storage.dir>/imports/<id>.xlsx}. Each belongs to its uploader
 * (anyone else gets 404, as for an unknown id) and lives until it has gone {@link #TTL} unused, its import is committed,
 * or the server restarts; every 10 minutes the expired ones are deleted, with any file no live upload owns (left by a
 * restart) once it is that old.
 */
@Component
class ImportSession {

    static final Duration TTL = Duration.ofHours(1);
    static final String GONE = "가져오기를 찾을 수 없습니다. 파일을 다시 올려 주세요.";
    private static final Logger log = LoggerFactory.getLogger(ImportSession.class);
    private static final String SUFFIX = ".xlsx";

    /** One upload. {@code lastUsed} moves on every use. {@code download}: a workbook req wrote (the rows a commit left out), only to download. */
    record Stored(UUID id, long ownerId, long projectId, String fileName, Path file, Instant lastUsed, boolean download) {}

    private final Path dir;
    private final Clock clock;
    private final Map<UUID, Stored> open = new ConcurrentHashMap<>();
    private final Set<UUID> committing = ConcurrentHashMap.newKeySet();

    /**
     * Makes {@code imports/} (and so {@code req.storage.dir}) at start: the backup scripts take it as the sign that a
     * folder is the attachment folder, and a storage path the server cannot write fails the start, not the first upload.
     */
    ImportSession(@Value("${req.storage.dir:./data/files}") String storageDir, Clock clock) throws IOException {
        this.dir = Files.createDirectories(Path.of(storageDir).toAbsolutePath().normalize().resolve("imports"));
        this.clock = clock;
    }

    /** Copies the stream to a new upload's file (complete before the upload exists). */
    Stored put(UserPrincipal u, long projectId, String fileName, InputStream in) throws IOException {
        return put(u, projectId, fileName, in, false);
    }

    /** A workbook req wrote for the user to download: never previewed or imported. */
    Stored putDownload(UserPrincipal u, long projectId, String fileName, InputStream in) throws IOException {
        return put(u, projectId, fileName, in, true);
    }

    private Stored put(UserPrincipal u, long projectId, String fileName, InputStream in, boolean download) throws IOException {
        Files.createDirectories(dir);
        UUID id = UUID.randomUUID();
        Path target = dir.resolve(id + SUFFIX);
        Path temp = dir.resolve("." + id + ".part");
        try {
            Files.copy(in, temp);
            Files.move(temp, target, StandardCopyOption.ATOMIC_MOVE);
        } finally {
            Files.deleteIfExists(temp);
        }
        Stored s = new Stored(id, u.id(), projectId, fileName, target, clock.instant(), download);
        open.put(id, s);
        return s;
    }

    /** The user's own live upload, now marked used; 404 for anything else, a download among them. */
    Stored get(UserPrincipal u, UUID id) {
        return use(u, id, false);
    }

    /** The user's own live download, now marked used; 404 for anything else. */
    Stored download(UserPrincipal u, UUID id) {
        return use(u, id, true);
    }

    private Stored use(UserPrincipal u, UUID id, boolean download) {
        Stored s = id == null ? null : open.get(id);
        if (s == null || s.ownerId() != u.id() || s.download() != download) throw gone();
        Instant now = clock.instant();
        if (expired(s, now)) {
            remove(id);
            throw gone();
        }
        Stored used = new Stored(s.id(), s.ownerId(), s.projectId(), s.fileName(), s.file(), now, s.download());
        open.replace(id, s, used);
        return used;
    }

    /** Runs {@code work} as the upload's only commit at a time (a second one meanwhile is 409); the upload is gone after. */
    <T> T commitOnce(UUID id, java.util.function.Supplier<T> work) {
        if (!committing.add(id)) throw new ApiException(HttpStatus.CONFLICT, "IMPORT_BUSY", "이미 반영하고 있습니다.");
        try {
            T result = work.get();
            remove(id);
            return result;
        } finally {
            committing.remove(id);
        }
    }

    void remove(UUID id) {
        Stored s = open.remove(id);
        if (s == null) return;
        try {
            Files.deleteIfExists(s.file());
        } catch (IOException e) {
            log.warn("Could not delete the import file {}", s.file(), e);
        }
    }

    @Scheduled(fixedDelay = 10, initialDelay = 10, timeUnit = TimeUnit.MINUTES)
    void sweep() {
        Instant now = clock.instant();
        for (Stored s : open.values()) if (expired(s, now) && !committing.contains(s.id())) remove(s.id());
        if (!Files.isDirectory(dir)) return;
        try (DirectoryStream<Path> files = Files.newDirectoryStream(dir)) {
            for (Path f : files) {
                if (isOwned(f)) continue;
                try {
                    if (Files.getLastModifiedTime(f).toInstant().plus(TTL).isBefore(now)) Files.deleteIfExists(f);
                } catch (IOException e) {
                    log.warn("Could not delete the stale import file {}", f, e);
                }
            }
        } catch (IOException e) {
            log.warn("Could not list {} for stale import files", dir, e);
        }
    }

    private boolean isOwned(Path f) {
        String name = f.getFileName().toString();
        if (!name.endsWith(SUFFIX)) return false;
        try {
            return open.containsKey(UUID.fromString(name.substring(0, name.length() - SUFFIX.length())));
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    private static boolean expired(Stored s, Instant now) {
        return s.lastUsed().plus(TTL).isBefore(now);
    }

    static ApiException gone() {
        return new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", GONE);
    }
}
