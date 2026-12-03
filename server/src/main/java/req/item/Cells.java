package req.item;

import java.util.ArrayList;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.function.Supplier;
import req.meta.FieldType;
import req.meta.ItemType;
import req.template.CoreContext;
import req.template.FieldCoercer;
import req.template.FieldDef;
import req.template.FieldValueException;
import req.template.ResolvedTemplate;
import req.template.RichText;
import req.template.TemplateContexts;
import req.template.TemplateService;

/**
 * Per-batch cell validation: which addresses an item has (its type, and the template of its 업무) and the canonical
 * value of a raw input. Templates and name lookups are cached for the batch. Reference cells (biz, system, owner, USER
 * and ITEM_REF fields) also accept an integral id, because that is what clients, undo and history hold.
 */
final class Cells {

    private final ItemRepository repo;
    private final TemplateService templates;
    private final long projectId;
    private final CoreContext base;
    private final Map<String, ResolvedTemplate> resolved = new HashMap<>();
    private final Map<ItemType, CoreContext> contexts = new EnumMap<>(ItemType.class);
    private final Map<String, Object> memo = new HashMap<>();
    private final Runnable beforeCodeLookup;

    /** {@code beforeCodeLookup} runs before an item is looked up by code, so the batch can write the creates it holds back. */
    Cells(ItemRepository repo, TemplateService templates, TemplateContexts lookups, long projectId, Runnable beforeCodeLookup) {
        this.repo = repo;
        this.templates = templates;
        this.projectId = projectId;
        this.base = lookups.forProject(projectId, List.of());
        this.beforeCodeLookup = beforeCodeLookup;
    }

    ResolvedTemplate template(ItemType type, Long bizId) {
        String key = type.name() + ":" + bizId;
        ResolvedTemplate t = resolved.get(key);
        if (t == null) {
            t = templates.resolve(projectId, type, bizId);
            resolved.put(key, t);
        }
        return t;
    }

    /**
     * The canonical value of {@code raw} at the address for an item of the type in the 업무; {@code itemId} is the item's,
     * null for a row being created. Throws FieldValueException, with UNKNOWN_FIELD for an address the item does not have.
     */
    Object value(ItemType type, Long bizId, Long itemId, FieldAddress a, String field, Object raw) {
        if (a == null || !a.allowedFor(type)) throw unknownField(field);
        Long id = id(raw);
        if (a.isField()) {
            FieldDef def = field(template(type, bizId), a.key());
            if (def == null) throw unknownField(field);
            if (id != null && def.type() == FieldType.USER) return user(id);
            if (id != null && def.type() == FieldType.ITEM_REF) return item(def, id);
            Object v = FieldCoercer.coerce(def, raw, context(type));
            return def.type() == FieldType.RICH_TEXT ? withFiles(v, itemId) : v;
        }
        if (a.belonging()) {
            if (a.core() == FieldAddress.Core.OWNER_SEQ) throw new FieldValueException("READ_ONLY", "소속 번호는 소속을 정하면 저절로 매겨집니다.");
            if (id != null) return id;
            if (Cells.text(raw) == null) return null;
            throw new FieldValueException(a.core() == FieldAddress.Core.OWNER_ITEM ? BatchRun.INVALID_OWNER : BatchRun.INVALID_PART,
                    "소속과 화면 요소는 항목 id로 정합니다.");
        }
        if (a.core() == FieldAddress.Core.OWNER) return owners(raw, type);
        if (id != null) {
            switch (a.core()) {
                case BIZ -> {
                    return biz(id);
                }
                case SYSTEM -> {
                    if (!repo.systemInProject(projectId, id)) throw new FieldValueException("UNKNOWN_SYSTEM", "알 수 없는 현행 시스템입니다: " + id);
                    return id;
                }
                default -> { }
            }
        }
        Object v = FieldCoercer.coerceCore(a.core().address, raw, context(type));
        return v == null && a.core() == FieldAddress.Core.ORIGIN ? "CURRENT" : v; // a blank 구분 is 현행
    }

    /** Equal canonical values (numbers compared by their JSON text, so 5 and 5L match). */
    boolean same(Object a, Object b) {
        if (Objects.equals(a, b)) return true;
        if (a == null || b == null) return false;
        return repo.toJson(a).equals(repo.toJson(b));
    }

    static FieldDef field(ResolvedTemplate t, String key) {
        for (FieldDef f : t.fields()) if (f.key().equals(key)) return f;
        return null;
    }

    /** The coercer's text normalization; null when blank. */
    static String text(Object raw) {
        return raw == null ? null : (String) FieldCoercer.coerceCore("name", raw, null);
    }

    private CoreContext context(ItemType type) {
        CoreContext c = contexts.get(type);
        if (c == null) {
            c = new Memo(template(type, null).statuses());
            contexts.put(type, c);
        }
        return c;
    }

    private static Long id(Object raw) {
        return raw instanceof Long || raw instanceof Integer || raw instanceof Short ? ((Number) raw).longValue() : null;
    }

    private long biz(long id) {
        Boolean active = repo.bizActive(projectId, id);
        if (active == null) throw new FieldValueException("UNKNOWN_BIZ", "알 수 없는 업무입니다: " + id);
        if (!active) throw new FieldValueException("INVALID_BIZ", "사용하지 않는 업무입니다");
        return id;
    }

    /**
     * The 담당자 of a raw value: a user id, a list of them, or text naming them by login or name, split at commas and line
     * breaks. Each once, in the order given; null for none.
     */
    @SuppressWarnings("unchecked")
    private List<Long> owners(Object raw, ItemType type) {
        List<Object> parts = new ArrayList<>();
        if (raw instanceof List<?> l) parts.addAll(l);
        else if (raw != null) parts.add(raw);
        LinkedHashSet<Long> out = new LinkedHashSet<>();
        for (Object p : parts) {
            Long id = id(p);
            if (id != null) out.add(user(id));
            else if (Cells.text(p) != null) out.addAll((List<Long>) FieldCoercer.coerceCore("owner", p, context(type)));
        }
        return out.isEmpty() ? null : List.copyOf(out);
    }

    private long user(long id) {
        if (!repo.activeUser(id)) throw new FieldValueException("UNKNOWN_USER", "알 수 없는 사용자입니다: " + id);
        return id;
    }

    /**
     * A body's pictures are files of the same item (the editor uploads them to the item first); a row being created has
     * none yet.
     */
    private Object withFiles(Object richValue, Long itemId) {
        Set<Long> files = RichText.attachmentIds(richValue);
        if (!files.isEmpty() && (itemId == null || !repo.itemFiles(itemId, files))) {
            throw new FieldValueException("RICH_TEXT_IMAGE", "본문 이미지는 이 항목에 첨부된 파일이어야 합니다.");
        }
        return richValue;
    }

    private long item(FieldDef def, long id) {
        ItemType ref = ItemType.valueOf(String.valueOf(def.options().get("refType")));
        if (!repo.liveTopItem(projectId, ref, id)) throw new FieldValueException("UNKNOWN_ITEM", "알 수 없는 항목입니다: " + id);
        return id;
    }

    private static FieldValueException unknownField(String field) {
        return new FieldValueException("UNKNOWN_FIELD", "알 수 없는 칸입니다: " + field);
    }

    /** The project's lookups with one type's statuses; name lookups are remembered for the batch (failures too). */
    private final class Memo implements CoreContext {
        private final List<String> statuses;

        Memo(List<String> statuses) {
            this.statuses = statuses;
        }

        @Override
        public Long userByLoginOrName(String text) {
            return remember("user:" + text, () -> base.userByLoginOrName(text));
        }

        /** Not remembered: an earlier create in the same batch may add the item. */
        @Override
        public Long itemByCode(ItemType type, String code) {
            beforeCodeLookup.run();
            return base.itemByCode(type, code);
        }

        @Override
        public Long bizByCodeOrName(String text) {
            return remember("biz:" + text, () -> base.bizByCodeOrName(text));
        }

        @Override
        public Long systemByName(String name) {
            return remember("system:" + name, () -> base.systemByName(name));
        }

        @Override
        public List<String> statuses() {
            return statuses;
        }

        private Long remember(String key, Supplier<Long> lookup) {
            if (memo.containsKey(key)) {
                Object v = memo.get(key);
                if (v instanceof FieldValueException e) throw e;
                return (Long) v;
            }
            try {
                Long v = lookup.get();
                memo.put(key, v);
                return v;
            } catch (FieldValueException e) {
                memo.put(key, e);
                throw e;
            }
        }
    }
}
