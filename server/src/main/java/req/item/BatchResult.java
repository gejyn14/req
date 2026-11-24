package req.item;

import java.util.List;
import java.util.UUID;

/**
 * What a batch did. {@code changed} and {@code deleted} hold the final state of the items it touched;
 * {@code createdIds} is index-aligned with the batch's creates, null where a create was rejected.
 */
public record BatchResult(UUID batchId, List<ItemDto> changed, List<ItemDto> deleted, List<Rejection> rejected, List<Long> createdIds) {}
