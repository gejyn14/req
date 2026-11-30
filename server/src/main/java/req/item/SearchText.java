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
import req.template.RichText;

/** The text an item is searched by: code, name and its text-like template values, lower-cased, space-separated. */
public final class SearchText {

    private static final Set<FieldType> TEXTUAL = EnumSet.of(FieldType.TEXT, FieldType.LONG_TEXT, FieldType.RICH_TEXT, FieldType.SELECT,
            FieldType.MULTI_SELECT);

    private SearchText() {}

    /** Uses the fields of {@code template} (the item's 업무 view), in template order; a rich text field by its text. */
    public static String of(ItemDto item, ResolvedTemplate template) {
        return of(item, template, null);
    }

    /** With a 명세's alias after its code, so a search finds it by either. */
    public static String of(ItemDto item, ResolvedTemplate template, String alias) {
        List<String> parts = new ArrayList<>();
        add(parts, item.code());
        add(parts, alias);
        add(parts, item.name());
        for (FieldDef f : template.fields()) {
            if (!TEXTUAL.contains(f.type())) continue;
            Object v = item.fields().get(f.key());
            if (f.type() == FieldType.RICH_TEXT) add(parts, RichText.textOf(v));
            else if (v instanceof Collection<?> c) c.forEach(o -> add(parts, o));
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
