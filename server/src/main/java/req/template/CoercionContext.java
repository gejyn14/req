package req.template;

import req.meta.ItemType;

/** Lookups the coercer needs for reference-like fields. Both return null when nothing matches. */
public interface CoercionContext {

    /**
     * The active user's id. A login always wins over a display name. A display name shared by two or more active
     * users must throw {@code FieldValueException("AMBIGUOUS_USER", ...)}.
     */
    Long userByLoginOrName(String text);

    Long itemByCode(ItemType type, String code);
}
