package req.item;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import req.meta.ItemType;

/**
 * One item as clients see it. {@code fields} holds the template values by key; empty values are absent. {@code createdBy}
 * lets a client show what the user may edit (a 현업 edits the 현업 요구사항 they wrote). {@code ownerItemId}: the 소속 of a
 * 현업 or BA 요구사항, {@code ownerSeq} a BA 요구사항's number under it, {@code ownerPartId} its pinned 화면 IO 항목; left out
 * of the JSON when empty, as they are on most rows of a list.
 */
public record ItemDto(long id, ItemType type, String code, String name, Long bizId, Long systemId, String origin, List<Long> ownerIds,
        String status, Long parentId, String sortKey, Map<String, Object> fields, long version, long createdBy, long updatedBy,
        Instant updatedAt, @JsonInclude(JsonInclude.Include.NON_NULL) Long ownerItemId,
        @JsonInclude(JsonInclude.Include.NON_NULL) Integer ownerSeq, @JsonInclude(JsonInclude.Include.NON_NULL) Long ownerPartId) {

    public ItemDto {
        ownerIds = ownerIds == null ? List.of() : List.copyOf(ownerIds);
    }

    /** Without a 소속, as an item read where it is not kept (a 기준선) has none. */
    public ItemDto(long id, ItemType type, String code, String name, Long bizId, Long systemId, String origin, List<Long> ownerIds, String status,
            Long parentId, String sortKey, Map<String, Object> fields, long version, long createdBy, long updatedBy, Instant updatedAt) {
        this(id, type, code, name, bizId, systemId, origin, ownerIds, status, parentId, sortKey, fields, version, createdBy, updatedBy, updatedAt,
                null, null, null);
    }

    /** The first 담당자, for what still names one (a list's 담당자 sort, a reminder's addressee). */
    @JsonProperty("ownerId")
    public Long ownerId() {
        return ownerIds.isEmpty() ? null : ownerIds.get(0);
    }

    /** Whether {@code userId} is one of the 담당자. */
    public boolean ownedBy(long userId) {
        return ownerIds.contains(userId);
    }
}
