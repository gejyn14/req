package req.link;

import java.util.LinkedHashSet;
import java.util.Set;
import req.meta.ItemType;
import req.meta.LinkType;

/**
 * A link column of a list, by the key the list, the export and the import share: {@code link:<TYPE>:out} when the row's
 * item is the link's from end, {@code link:<TYPE>:in} when it is the to end. A lateral type has one column, {@code out},
 * that holds both directions.
 */
public record LinkColumn(LinkType type, boolean out) {

    private static final String PREFIX = "link:";

    /** The column of a key, or null when the key names no link column. */
    public static LinkColumn parse(String key) {
        if (key == null || !key.startsWith(PREFIX)) return null;
        String[] p = key.split(":");
        if (p.length != 3 || !(p[2].equals("out") || p[2].equals("in"))) return null;
        try {
            LinkType t = LinkType.valueOf(p[1]);
            if (t.lateral() && p[2].equals("in")) return null;
            return new LinkColumn(t, p[2].equals("out"));
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    public String key() {
        return PREFIX + type.name() + (out ? ":out" : ":in");
    }

    /** Whether a list of {@code itemType} has this column. */
    public boolean fits(ItemType itemType) {
        return !others(itemType).isEmpty();
    }

    /** The types the other end may have when the row's item is of {@code itemType}, in the link type's order. */
    public Set<ItemType> others(ItemType itemType) {
        Set<ItemType> out = new LinkedHashSet<>();
        for (LinkType.Pair p : type.allowedPairs()) {
            if (this.out && p.from() == itemType) out.add(p.to());
            if ((!this.out || type.lateral()) && p.to() == itemType) out.add(p.from());
        }
        return out;
    }

    /** The column's header as the list shows it (web/src/grid/columns.ts). */
    public String label() {
        return out ? type.forwardLabel() : type.reverseLabel();
    }
}
