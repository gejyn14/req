package req.item;

import java.util.Collection;
import java.util.EnumMap;
import java.util.Map;
import java.util.function.Predicate;
import org.springframework.stereotype.Component;
import req.meta.ItemType;

/** Automatic codes: the type's prefix plus a 4-digit per-project counter ({@code code_seq}), starting at 0001. */
@Component
class CodeGenerator {

    private final ItemRepository repo;

    CodeGenerator(ItemRepository repo) {
        this.repo = repo;
    }

    /** The automatic code of counter value {@code v}. */
    static String code(ItemType type, long v) {
        return type.autoPrefix() + "%04d".formatted(v);
    }

    /** The counter value of an automatic code of the type. */
    static long value(ItemType type, String code) {
        return Long.parseLong(code.substring(type.autoPrefix().length()));
    }

    /**
     * Locks the counters of the types in name order, so two batches numbering several types never deadlock, and gives the
     * batch's numbering of them.
     */
    Numbering lock(long projectId, Collection<ItemType> types) {
        Numbering n = new Numbering(projectId);
        types.stream().map(Enum::name).distinct().sorted().forEach(t -> n.counter(ItemType.valueOf(t)));
        return n;
    }

    /**
     * One batch's automatic codes. The batch holds each counter's row lock from its first use, so the counter is read once,
     * counted on here and written back by {@link #save}: the same codes one database increment per code would give.
     */
    final class Numbering {
        private final long projectId;
        private final Map<ItemType, Long> next = new EnumMap<>(ItemType.class);
        private final Map<ItemType, Long> stored = new EnumMap<>(ItemType.class);

        private Numbering(long projectId) {
            this.projectId = projectId;
        }

        /** The next free code; a value someone already typed in by hand is skipped (and used up). */
        String next(ItemType type, Predicate<String> taken) {
            long v = counter(type);
            String code;
            do {
                code = code(type, v++);
            } while (taken.test(code));
            next.put(type, v);
            return code;
        }

        /** The counter value {@link #next} tries first for the type. */
        long peek(ItemType type) {
            return counter(type);
        }

        /** Writes back the counters this batch moved on. */
        void save() {
            next.forEach((type, v) -> {
                if (!v.equals(stored.get(type))) repo.setCodeSeq(projectId, type, v);
                stored.put(type, v);
            });
        }

        private long counter(ItemType type) {
            Long v = next.get(type);
            if (v == null) {
                v = repo.lockCodeSeq(projectId, type);
                next.put(type, v);
                stored.put(type, v);
            }
            return v;
        }
    }
}
