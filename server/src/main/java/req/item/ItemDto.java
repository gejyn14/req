package req.item;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.time.Instant;
import java.util.Map;
import req.meta.ItemType;

/**
 * One item as clients see it. {@code fields} holds the template values by key; empty values are absent. {@code createdBy}
 * lets a client show what the user may edit (a 현업 edits the 현업 요구사항 they wrote). {@code ownerItemId}: the 소속 of a
 * 현업 or BA 요구사항, {@code ownerSeq} a BA 요구사항's number under it, {@code ownerPartId} its pinned 화면 IO 항목; left out
 * of the JSON when empty, as they are on most rows of a list.
 */
public record ItemDto(long id, ItemType type, String code, String name, Long bizId, Long systemId, String origin, Long ownerId,
        String status, Long parentId, String sortKey, Map<String, Object> fields, long version, long createdBy, long updatedBy,
        Instant updatedAt, @JsonInclude(JsonInclude.Include.NON_NULL) Long ownerItemId,
        @JsonInclude(JsonInclude.Include.NON_NULL) Integer ownerSeq, @JsonInclude(JsonInclude.Include.NON_NULL) Long ownerPartId) {

    /** Without a 소속, as an item read where it is not kept (a 기준선) has none. */
    public ItemDto(long id, ItemType type, String code, String name, Long bizId, Long systemId, String origin, Long ownerId, String status,
            Long parentId, String sortKey, Map<String, Object> fields, long version, long createdBy, long updatedBy, Instant updatedAt) {
        this(id, type, code, name, bizId, systemId, origin, ownerId, status, parentId, sortKey, fields, version, createdBy, updatedBy, updatedAt,
                null, null, null);
    }
}
