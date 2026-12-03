package req.item;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import req.meta.ItemType;

/** The mutable state of one item while a batch works on it (the row is locked, so it matches the database). */
final class ItemRow {

    long id;
    long projectId;
    ItemType type;
    String code;
    String name = "";
    Long bizId;
    Long systemId;
    String origin = "CURRENT";
    /** The 담당자, in the order they were named; empty for none. */
    List<Long> ownerIds = List.of();
    String status = "";
    Long parentId;
    String sortKey;
    Map<String, Object> fields = new LinkedHashMap<>();
    long version = 1;
    long createdBy;
    long updatedBy;
    Instant updatedAt;
    Instant deletedAt;
    Long ownerItemId;
    Integer ownerSeq;
    Long ownerPartId;

    static ItemRow of(ItemDto d) {
        ItemRow r = new ItemRow();
        r.id = d.id();
        r.type = d.type();
        r.code = d.code();
        r.name = d.name();
        r.bizId = d.bizId();
        r.systemId = d.systemId();
        r.origin = d.origin();
        r.ownerIds = d.ownerIds();
        r.status = d.status();
        r.parentId = d.parentId();
        r.sortKey = d.sortKey();
        r.fields = new LinkedHashMap<>(d.fields());
        r.version = d.version();
        r.createdBy = d.createdBy();
        r.updatedBy = d.updatedBy();
        r.updatedAt = d.updatedAt();
        r.ownerItemId = d.ownerItemId();
        r.ownerSeq = d.ownerSeq();
        r.ownerPartId = d.ownerPartId();
        return r;
    }

    boolean deleted() {
        return deletedAt != null;
    }

    /** The canonical value at the address; empty name and status read as null. */
    Object get(FieldAddress a) {
        if (a.isField()) return fields.get(a.key());
        return switch (a.core()) {
            case CODE -> code;
            case NAME -> name.isEmpty() ? null : name;
            case BIZ -> bizId;
            case SYSTEM -> systemId;
            case ORIGIN -> origin;
            case OWNER -> ownerIds.isEmpty() ? null : ownerIds;
            case STATUS -> status.isEmpty() ? null : status;
            case OWNER_ITEM -> ownerItemId;
            case OWNER_SEQ -> ownerSeq;
            case OWNER_PART -> ownerPartId;
        };
    }

    /** Sets a canonical value; null removes a template value and empties name and status. */
    void set(FieldAddress a, Object v) {
        if (a.isField()) {
            if (v == null) fields.remove(a.key());
            else fields.put(a.key(), v);
            return;
        }
        switch (a.core()) {
            case CODE -> code = (String) v;
            case NAME -> name = v == null ? "" : v.toString();
            case BIZ -> bizId = id(v);
            case SYSTEM -> systemId = id(v);
            case ORIGIN -> origin = v == null ? "CURRENT" : v.toString();
            case OWNER -> ownerIds = ids(v);
            case STATUS -> status = v == null ? "" : v.toString();
            case OWNER_ITEM -> ownerItemId = id(v);
            case OWNER_SEQ -> ownerSeq = v == null ? null : ((Number) v).intValue();
            case OWNER_PART -> ownerPartId = id(v);
        }
    }

    /** The column value for a core field. */
    Object column(FieldAddress.Core c) {
        return switch (c) {
            case CODE -> code;
            case NAME -> name;
            case BIZ -> bizId;
            case SYSTEM -> systemId;
            case ORIGIN -> origin;
            case OWNER -> arrayLiteral(ownerIds);
            case STATUS -> status;
            case OWNER_ITEM -> ownerItemId;
            case OWNER_SEQ -> ownerSeq;
            case OWNER_PART -> ownerPartId;
        };
    }

    /** Every non-empty value by address, for the CREATE history row. */
    Map<String, Object> snapshot() {
        Map<String, Object> m = new LinkedHashMap<>();
        for (FieldAddress.Core c : FieldAddress.Core.values()) {
            Object v = get(FieldAddress.of(c));
            if (v != null) m.put(c.address, v);
        }
        fields.forEach((k, v) -> m.put(FieldAddress.FIELDS_PREFIX + k, v));
        return m;
    }

    ItemDto dto() {
        return new ItemDto(id, type, code, name, bizId, systemId, origin, ownerIds, status, parentId, sortKey, new LinkedHashMap<>(fields),
                version, createdBy, updatedBy, updatedAt, ownerItemId, ownerSeq, ownerPartId);
    }

    private static Long id(Object v) {
        return v == null ? null : ((Number) v).longValue();
    }

    /** A 담당자 value (a list of user ids, or null for none) as a list. */
    static List<Long> ids(Object v) {
        if (v == null) return List.of();
        if (v instanceof Number n) return List.of(n.longValue());
        return ((List<?>) v).stream().map(x -> ((Number) x).longValue()).distinct().toList();
    }

    /** A PostgreSQL array literal of the ids, for a bigint[] column bound as text. */
    static String arrayLiteral(List<Long> ids) {
        StringBuilder b = new StringBuilder("{");
        for (Long id : ids) b.append(b.length() > 1 ? "," : "").append(id);
        return b.append('}').toString();
    }
}
