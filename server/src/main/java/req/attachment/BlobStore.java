package req.attachment;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.util.HexFormat;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * Attachment files on disk ({@code req.storage.dir}), each named by the SHA-256 of its bytes at
 * {@code <dir>/<sha[0..2]>/<sha[2..4]>/<sha>}: the same bytes are stored once. A stream is received into a temp file in
 * the store's own folder (same file system, so the move into place is one atomic rename) while it is hashed; it is never
 * held in memory. A file in place is complete and never rewritten. Which files are still wanted is the database's
 * business ({@code blob_file}, {@link BlobGc}).
 */
@Component
public class BlobStore {

    /** A file in its place. */
    public record StoredBlob(String sha256, long size) {}

    /** A stream received into {@code temp}, hashed, not yet in its place: {@link #keep} it or {@link #discard} it. */
    public record Received(Path temp, String sha256, long size) {}

    private static final Logger log = LoggerFactory.getLogger(BlobStore.class);
    private static final Pattern SHA = Pattern.compile("[0-9a-f]{64}");
    private static final String TEMP_PREFIX = ".upload-";
    private static final String TEMP_SUFFIX = ".tmp";
    private static final int BUFFER = 64 * 1024;

    private final Path dir;

    public BlobStore(@Value("${req.storage.dir:./data/files}") String dir) {
        this.dir = Path.of(dir).toAbsolutePath().normalize();
    }

    /** {@link #receive} then {@link #keep}: the file is in its place when this returns. */
    public StoredBlob put(InputStream in) throws IOException {
        Received r = receive(in);
        try {
            return keep(r);
        } finally {
            discard(r);
        }
    }

    /** Streams {@code in} through SHA-256 into a temp file in the store folder; on any failure the temp file is gone. */
    public Received receive(InputStream in) throws IOException {
        Files.createDirectories(dir);
        Path temp = Files.createTempFile(dir, TEMP_PREFIX, TEMP_SUFFIX);
        try {
            MessageDigest md = sha256();
            long size = 0;
            byte[] buf = new byte[BUFFER];
            try (OutputStream out = Files.newOutputStream(temp)) {
                int n;
                while ((n = in.read(buf)) != -1) {
                    md.update(buf, 0, n);
                    out.write(buf, 0, n);
                    size += n;
                }
            }
            return new Received(temp, HexFormat.of().formatHex(md.digest()), size);
        } catch (IOException | RuntimeException e) {
            Files.deleteIfExists(temp);
            throw e;
        }
    }

    /**
     * Moves the received file to its place, atomically, unless a file is there already (the same bytes: the temp file is
     * dropped). Callers that must not race the GC call it while holding the blob's {@code blob_file} row.
     */
    public StoredBlob keep(Received r) throws IOException {
        Path target = path(r.sha256());
        if (!Files.exists(target)) {
            Files.createDirectories(target.getParent());
            try {
                Files.move(r.temp(), target, StandardCopyOption.ATOMIC_MOVE);
            } catch (IOException e) {
                if (!Files.exists(target)) throw e; // else the same bytes got there first
            }
        }
        Files.deleteIfExists(r.temp());
        return new StoredBlob(r.sha256(), r.size());
    }

    /** Deletes the temp file if it is still there; never throws. */
    public void discard(Received r) {
        try {
            Files.deleteIfExists(r.temp());
        } catch (IOException e) {
            log.warn("Could not delete the upload temp file {}", r.temp(), e);
        }
    }

    /** Where the file of {@code sha256} (64 lowercase hex digits) is or would be. */
    public Path path(String sha256) {
        if (sha256 == null || !SHA.matcher(sha256).matches()) throw new IllegalArgumentException("not a SHA-256: " + sha256);
        return dir.resolve(sha256.substring(0, 2)).resolve(sha256.substring(2, 4)).resolve(sha256);
    }

    /** Deletes the file of {@code sha256}; false when there was none. */
    public boolean delete(String sha256) throws IOException {
        return Files.deleteIfExists(path(sha256));
    }

    /** Deletes temp files left by uploads that died (a crash, a kill) last modified before {@code cutoff}; how many. */
    public int sweepTemps(Instant cutoff) {
        if (!Files.isDirectory(dir)) return 0;
        int n = 0;
        try (DirectoryStream<Path> temps = Files.newDirectoryStream(dir, TEMP_PREFIX + "*" + TEMP_SUFFIX)) {
            for (Path t : temps) {
                try {
                    if (Files.getLastModifiedTime(t).toInstant().isBefore(cutoff) && Files.deleteIfExists(t)) n++;
                } catch (IOException e) {
                    log.warn("Could not delete the stale upload temp file {}", t, e);
                }
            }
        } catch (IOException e) {
            log.warn("Could not list {} for stale upload temp files", dir, e);
        }
        return n;
    }

    private static MessageDigest sha256() {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
