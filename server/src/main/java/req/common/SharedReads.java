package req.common;

import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Supplier;

/**
 * Reads of one key that overlap share one. A caller waits for the read in progress, if any, to end and then takes the
 * next read, which starts after it came and which every caller coming before that start shares: what a caller gets is
 * never older than a read of its own would be, and a crowd of callers costs two reads, not one each.
 */
public final class SharedReads<K, V> {

    private final class Slot {
        /** The read in progress. */
        CompletableFuture<V> running;
        /** The read the callers coming now share; it starts when {@link #running} ends. */
        CompletableFuture<V> next;
    }

    private final Map<K, Slot> slots = new ConcurrentHashMap<>();

    /** The value of a {@code read} that started after this call; a read's exception goes to every caller sharing it. */
    public V get(K key, Supplier<V> read) {
        Slot s = slots.computeIfAbsent(key, k -> new Slot());
        CompletableFuture<V> mine;
        CompletableFuture<V> before = null;
        boolean lead;
        synchronized (s) {
            lead = s.next == null;
            if (lead) {
                s.next = new CompletableFuture<>();
                before = s.running;
            }
            mine = s.next;
        }
        if (lead) {
            if (before != null) before.handle((v, e) -> null).join();
            synchronized (s) {
                s.running = mine;
                s.next = null;
            }
            try {
                mine.complete(read.get());
            } catch (RuntimeException | Error e) {
                mine.completeExceptionally(e);
            } finally {
                synchronized (s) {
                    if (s.running == mine) s.running = null;
                    // A slot dropped while a caller holds it only costs that caller its sharing, never a stale value.
                    if (s.running == null && s.next == null) slots.remove(key, s);
                }
            }
        }
        try {
            return mine.join();
        } catch (CompletionException e) {
            if (e.getCause() instanceof RuntimeException r) throw r;
            if (e.getCause() instanceof Error r) throw r;
            throw e;
        }
    }
}
