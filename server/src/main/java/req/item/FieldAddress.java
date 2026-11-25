package req.item;

import req.meta.ItemType;

/** A parsed cell address: a core field, or {@code fields.<key>} for a template field. */
record FieldAddress(String text, Core core, String key) {

    /** The core fields and their columns. */
    enum Core {
        CODE("code", "code"), NAME("name", "name"), BIZ("biz", "biz_id"), SYSTEM("system", "system_id"),
        ORIGIN("origin", "origin"), OWNER("owner", "owner_id"), STATUS("status", "status");

        final String address;
        final String column;

        Core(String address, String column) {
            this.address = address;
            this.column = column;
        }
    }

    static final String FIELDS_PREFIX = "fields.";
    static final FieldAddress CODE = of(Core.CODE);
    static final FieldAddress BIZ = of(Core.BIZ);

    static FieldAddress of(Core c) {
        return new FieldAddress(c.address, c, null);
    }

    /** Null when the text is not an address. */
    static FieldAddress parse(String text) {
        if (text == null) return null;
        for (Core c : Core.values()) if (c.address.equals(text)) return of(c);
        if (text.startsWith(FIELDS_PREFIX) && text.length() > FIELDS_PREFIX.length()) {
            return new FieldAddress(text, null, text.substring(FIELDS_PREFIX.length()));
        }
        return null;
    }

    boolean isField() {
        return key != null;
    }

    /** CONTENT: code, name or a template field. STATUS. OWNER. PLACEMENT: 업무, 현행 시스템, 구분. */
    enum ChangeKind { CONTENT, STATUS, OWNER, PLACEMENT }

    ChangeKind changeKind() {
        if (isField()) return ChangeKind.CONTENT;
        return switch (core) {
            case CODE, NAME -> ChangeKind.CONTENT;
            case STATUS -> ChangeKind.STATUS;
            case OWNER -> ChangeKind.OWNER;
            case BIZ, SYSTEM, ORIGIN -> ChangeKind.PLACEMENT;
        };
    }

    /** Child types have no status of their own. */
    boolean allowedFor(ItemType type) {
        return !(core == Core.STATUS && type.kind() == ItemType.Kind.CHILD);
    }
}
