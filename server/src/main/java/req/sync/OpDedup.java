package req.sync;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Supplier;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.TextMessage;

/**
 * Remembers the serialized answer (ack or error) to each user's last {@value #PER_USER} batch ops, so a resent op is
 * answered again instead of applied again. The same op arriving on two sockets at once runs once; the second waits
 * for the first's answer.
 */
@Component
public class OpDedup {

    static final int PER_USER = 1000;

    private final ConcurrentHashMap<Long, Map<String, CompletableFuture<byte[]>>> byUser = new ConcurrentHashMap<>();

    /** Runs {@code work} unless the op ran before (or is running); either way returns its answer. */
    public TextMessage once(long userId, String op, Supplier<TextMessage> work) {
        Map<String, CompletableFuture<byte[]>> ops = byUser.computeIfAbsent(userId, id -> lru());
        CompletableFuture<byte[]> mine = new CompletableFuture<>();
        CompletableFuture<byte[]> earlier;
        synchronized (ops) {
            earlier = ops.putIfAbsent(op, mine);
        }
        if (earlier != null) return new TextMessage(earlier.join());
        try {
            TextMessage answer = work.get();
            mine.complete(answer.asBytes());
            return answer;
        } catch (RuntimeException | Error e) {
            synchronized (ops) {
                ops.remove(op, mine);
            }
            mine.completeExceptionally(e);
            throw e;
        }
    }

    private static Map<String, CompletableFuture<byte[]>> lru() {
        return new LinkedHashMap<>(16, 0.75f, true) {
            @Override
            protected boolean removeEldestEntry(Map.Entry<String, CompletableFuture<byte[]>> eldest) {
                return size() > PER_USER;
            }
        };
    }
}
