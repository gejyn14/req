package req.item;

import java.time.Instant;
import java.util.Map;
import req.meta.ItemType;

/**
 * One item as clients see it. {@code fields} holds the template values by key; empty values are absent. {@code createdBy}
 * lets a client show what the user may edit (a 현업 edits the 현업 요구사항 they wrote).
 */
public record ItemDto(long id, ItemType type, String code, String name, Long bizId, Long systemId, String origin, Long ownerId,
        String status, Long parentId, String sortKey, Map<String, Object> fields, long version, long createdBy, long updatedBy,
        Instant updatedAt) {}
