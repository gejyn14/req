package req.item;

import java.util.Collection;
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

    /** Locks the counters of the types in name order, so two batches numbering several types never deadlock. */
    void lock(long projectId, Collection<ItemType> types) {
        types.stream().map(Enum::name).distinct().sorted().forEach(t -> repo.lockCodeSeq(projectId, ItemType.valueOf(t)));
    }

    /** The next free code; a value someone already typed in by hand is skipped. */
    String next(long projectId, ItemType type, Predicate<String> taken) {
        while (true) {
            String code = type.autoPrefix() + "%04d".formatted(repo.nextCodeValue(projectId, type));
            if (!taken.test(code)) return code;
        }
    }
}
