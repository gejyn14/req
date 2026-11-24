package req.attachment;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.FileTime;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.HexFormat;
import java.util.List;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class BlobStoreTest {

    @TempDir Path dir;

    private static String sha(byte[] b) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(b));
    }

    private List<Path> files() throws IOException {
        try (Stream<Path> s = Files.walk(dir)) {
            return s.filter(Files::isRegularFile).toList();
        }
    }

    @Test
    void putStoresUnderItsHashOnce() throws Exception {
        BlobStore store = new BlobStore(dir.toString());
        byte[] bytes = "화면 설명서".getBytes(StandardCharsets.UTF_8);
        BlobStore.StoredBlob a = store.put(new ByteArrayInputStream(bytes));
        BlobStore.StoredBlob b = store.put(new ByteArrayInputStream(bytes));
        String sha = sha(bytes);
        assertThat(a.sha256()).isEqualTo(sha);
        assertThat(a.size()).isEqualTo(bytes.length);
        assertThat(b).isEqualTo(a);
        Path p = store.path(sha);
        assertThat(p).isEqualTo(dir.resolve(sha.substring(0, 2)).resolve(sha.substring(2, 4)).resolve(sha));
        assertThat(Files.readAllBytes(p)).isEqualTo(bytes);
        assertThat(files()).containsExactly(p); // no temp file left behind
    }

    @Test
    void aFailedStreamLeavesNoTempFile() throws Exception {
        BlobStore store = new BlobStore(dir.toString());
        InputStream broken = new InputStream() {
            int n;

            @Override
            public int read() throws IOException {
                if (n++ > 10) throw new IOException("connection reset");
                return 'x';
            }
        };
        assertThatThrownBy(() -> store.put(broken)).isInstanceOf(IOException.class);
        assertThat(files()).isEmpty();
    }

    @Test
    void receiveWritesItsTempFileInTheStoreFolder() throws Exception {
        BlobStore store = new BlobStore(dir.toString());
        BlobStore.Received r = store.receive(new ByteArrayInputStream(new byte[] {1, 2, 3}));
        assertThat(r.temp().getParent()).isEqualTo(dir); // same file system: the move into place is atomic
        assertThat(Files.exists(r.temp())).isTrue();
        store.discard(r);
        assertThat(files()).isEmpty();
    }

    @Test
    void pathRefusesAnythingButAHash() {
        BlobStore store = new BlobStore(dir.toString());
        assertThatThrownBy(() -> store.path("../../etc/passwd")).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> store.path("ABC")).isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void sweepTempsDeletesOnlyOldLeftovers() throws Exception {
        BlobStore store = new BlobStore(dir.toString());
        BlobStore.Received old = store.receive(new ByteArrayInputStream(new byte[] {1}));
        BlobStore.Received fresh = store.receive(new ByteArrayInputStream(new byte[] {2}));
        Instant now = Instant.now();
        Files.setLastModifiedTime(old.temp(), FileTime.from(now.minusSeconds(3 * 86_400)));
        BlobStore.StoredBlob kept = store.put(new ByteArrayInputStream(new byte[] {3}));
        Files.setLastModifiedTime(store.path(kept.sha256()), FileTime.from(now.minusSeconds(3 * 86_400)));
        assertThat(store.sweepTemps(now.minusSeconds(86_400))).isEqualTo(1);
        assertThat(Files.exists(old.temp())).isFalse();
        assertThat(Files.exists(fresh.temp())).isTrue();
        assertThat(Files.exists(store.path(kept.sha256()))).isTrue(); // blobs are not temps
    }
}
