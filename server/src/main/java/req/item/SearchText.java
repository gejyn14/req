package req.item;

import java.util.ArrayList;
import java.util.Collection;
import java.util.EnumSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import req.meta.FieldType;
import req.template.FieldDef;
import req.template.ResolvedTemplate;

/** The text an item is searched by: code, name and its text-like template values, lower-cased, space-separated. */
public final class SearchText {

    private static final Set<FieldType> TEXTUAL = EnumSet.of(FieldType.TEXT, FieldType.LONG_TEXT, FieldType.SELECT, FieldType.MULTI_SELECT);

    private SearchText() {}

    /** Uses the fields of {@code template} (the item's 업무 view), in template order. */
    public static String of(ItemDto item, ResolvedTemplate template) {
        List<String> parts = new ArrayList<>();
        add(parts, item.code());
        add(parts, item.name());
        for (FieldDef f : template.fields()) {
            if (!TEXTUAL.contains(f.type())) continue;
            Object v = item.fields().get(f.key());
            if (v instanceof Collection<?> c) c.forEach(o -> add(parts, o));
            else add(parts, v);
        }
        return String.join(" ", parts).toLowerCase(Locale.ROOT);
    }

    private static void add(List<String> parts, Object v) {
        if (v == null) return;
        String s = v.toString().strip();
        if (!s.isEmpty()) parts.add(s);
    }
}
