package req.template;

import java.time.Clock;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Consumer;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.event.EventListener;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import req.auth.Capability;
import req.auth.Role;
import req.auth.UserPrincipal;
import req.common.ApiException;
import req.common.Josa;
import req.meta.FieldType;
import req.meta.ItemType;
import req.project.BizTree;
import req.project.Permissions;
import req.project.ProjectCreatedEvent;
import req.project.ProjectRepository;
import req.template.TemplateRepository.FieldRow;
import req.template.TemplateRepository.TemplateRow;

/**
 * Templates: the fields and statuses of each item type in a project, with per-업무 additions and hidden fields.
 * Field order is {@code sort_key} text, zero-padded numbers in steps of 1000, rewritten on reorder.
 */
@Service
public class TemplateService {

    static final int STEP = 1000;

    /** What one 업무 adds to and hides from the project-wide fields of an item type. */
    public record Overrides(List<FieldDef> added, Set<String> hidden) {}

    private final TemplateRepository repo;
    private final ProjectRepository projects;
    private final Permissions permissions;
    private final ApplicationEventPublisher events;
    private final Clock clock;

    public TemplateService(TemplateRepository repo, ProjectRepository projects, Permissions permissions, ApplicationEventPublisher events,
            Clock clock) {
        this.repo = repo;
        this.projects = projects;
        this.permissions = permissions;
        this.events = events;
        this.clock = clock;
    }

    // ---- reading

    @Transactional(readOnly = true)
    public ResolvedTemplate resolve(long projectId, ItemType type, Long bizId) {
        TemplateRow t = require(projectId, type, false);
        List<Long> lineage = bizId == null ? List.of() : projects.bizTree(projectId).lineage(bizId);
        Set<String> hidden = repo.hidden(t.id(), lineage);
        List<FieldDef> fields = repo.liveFields(t.id()).stream().filter(f -> shows(f.bizId(), f.key(), lineage, hidden))
                .map(FieldRow::def).toList();
        return new ResolvedTemplate(type, t.version(), t.statuses(), fields, t.document());
    }

    /**
     * A project-wide field shows to the items of every 업무 that does not hide it; a field an 업무 added, to its items only.
     * An 업무's setting holds under it too: {@code lineage} is the item's 업무 and those above it ({@link BizTree#lineage}),
     * {@code hidden} what any of them hides.
     */
    public static boolean shows(Long fieldBiz, String key, java.util.Collection<Long> lineage, Set<String> hidden) {
        return fieldBiz == null ? !hidden.contains(key) : lineage.contains(fieldBiz);
    }

    private static Set<String> hiddenOver(Map<String, Set<String>> hidden, ItemType type, List<Long> lineage) {
        Set<String> out = new LinkedHashSet<>();
        for (Long b : lineage) out.addAll(hidden.getOrDefault(type + ":" + b, Set.of()));
        return out;
    }

    /** The keys of the required fields of one item type that the items of one 업무 (null: none) show. */
    public record Required(ItemType type, Long bizId, List<String> keys) {}

    /**
     * Every (item type, 업무) of the project whose items show a required field, with those fields' keys, and every one of
     * a type whose document is its content, whose items must say something there (keys empty when it has no required
     * field).
     */
    @Transactional(readOnly = true)
    public List<Required> required(long projectId) {
        Map<ItemType, List<FieldRow>> fields = new LinkedHashMap<>();
        for (var f : repo.requiredFields(projectId)) fields.computeIfAbsent(f.type(), k -> new ArrayList<>()).add(f.field());
        Map<String, Set<String>> hidden = new LinkedHashMap<>();
        for (var h : repo.hiddenFields(projectId)) hidden.computeIfAbsent(h.type() + ":" + h.bizId(), k -> new LinkedHashSet<>()).add(h.key());
        List<Long> bizIds = new ArrayList<>();
        bizIds.add(null);
        bizIds.addAll(repo.bizIds(projectId));
        BizTree tree = projects.bizTree(projectId);
        List<Required> out = new ArrayList<>();
        for (ItemType type : ItemType.values()) {
            List<FieldRow> defs = fields.getOrDefault(type, List.of());
            boolean document = type.body() == ItemType.Body.DOCUMENT;
            if (defs.isEmpty() && !document) continue;
            for (Long biz : bizIds) {
                List<Long> lineage = tree.lineage(biz);
                Set<String> hides = hiddenOver(hidden, type, lineage);
                List<String> keys = defs.stream().filter(f -> shows(f.bizId(), f.key(), lineage, hides)).map(FieldRow::key).toList();
                if (!keys.isEmpty() || document) out.add(new Required(type, biz, keys));
            }
        }
        return out;
    }

    /**
     * What 문서화 미완료 means for one item type, as {@link #required} counts it, in words a reader can repeat: the labels of
     * the required fields every 업무 shows, whether an empty document counts, and each 업무 whose items see other ones
     * (the project-wide required fields it hides, the required fields it added).
     */
    public record RequiredRule(ItemType type, List<String> fields, boolean document, List<BizFields> biz) {}

    public record BizFields(long bizId, List<String> hidden, List<String> added) {}

    /** One rule per item type, in the menu's order. */
    @Transactional(readOnly = true)
    public List<RequiredRule> requiredRules(long projectId) {
        Map<ItemType, List<FieldRow>> fields = new LinkedHashMap<>();
        for (var f : repo.requiredFields(projectId)) fields.computeIfAbsent(f.type(), k -> new ArrayList<>()).add(f.field());
        Map<String, Set<String>> hidden = new LinkedHashMap<>();
        for (var h : repo.hiddenFields(projectId)) hidden.computeIfAbsent(h.type() + ":" + h.bizId(), k -> new LinkedHashSet<>()).add(h.key());
        List<Long> bizIds = repo.bizIds(projectId);
        List<RequiredRule> out = new ArrayList<>();
        for (ItemType type : ItemType.values()) {
            List<FieldRow> defs = fields.getOrDefault(type, List.of());
            List<String> everywhere = defs.stream().filter(f -> f.bizId() == null).map(FieldRow::label).toList();
            List<BizFields> biz = new ArrayList<>();
            for (long b : bizIds) {
                Set<String> hides = hidden.getOrDefault(type + ":" + b, Set.of());
                List<String> gone = defs.stream().filter(f -> f.bizId() == null && hides.contains(f.key())).map(FieldRow::label).toList();
                List<String> added = defs.stream().filter(f -> f.bizId() != null && f.bizId() == b).map(FieldRow::label).toList();
                if (!gone.isEmpty() || !added.isEmpty()) biz.add(new BizFields(b, gone, added));
            }
            out.add(new RequiredRule(type, everywhere, type.body() == ItemType.Body.DOCUMENT, biz));
        }
        return out;
    }

    @Transactional(readOnly = true)
    public Overrides overrides(UserPrincipal u, long projectId, ItemType type, long bizId) {
        u.require(Capability.REGISTER_TEAM);
        TemplateRow t = require(projectId, type, false);
        List<FieldDef> added = repo.liveFields(t.id()).stream().filter(f -> f.bizId() != null && f.bizId() == bizId)
                .map(FieldRow::def).toList();
        return new Overrides(added, repo.hidden(t.id(), bizId));
    }

    // ---- seeding

    @EventListener
    public void onProjectCreated(ProjectCreatedEvent e) {
        if (e.copyTemplatesFrom() != null) copy(e.copyTemplatesFrom(), e.projectId());
        else seedDefaults(e.projectId());
    }

    /** Creates the default template of every item type the project lacks. Existing templates are left alone. */
    @Transactional
    public void seedDefaults(long projectId) {
        for (ItemType type : ItemType.values()) {
            repo.insertTemplate(projectId, type, type.defaultStatuses(), DefaultTemplates.document(type)).ifPresent(id -> {
                int n = 0;
                for (FieldDef d : DefaultTemplates.fields(type)) {
                    n += STEP;
                    repo.insertField(id, null, d.key(), d.label(), d.type(), d.options(), d.required(), sortKey(n), d.help());
                }
            });
        }
    }

    /**
     * Copies statuses (the fixed ones for the types whose statuses are fixed) and project-wide live fields (added 업무 fields stay
     * behind); missing types get the defaults.
     */
    @Transactional
    public void copy(long fromProject, long toProject) {
        for (ItemType type : ItemType.values()) {
            var src = repo.template(fromProject, type, false);
            if (src.isEmpty()) continue;
            repo.insertTemplate(toProject, type, type.fixedStatuses() ? type.defaultStatuses() : src.get().statuses(), src.get().document()).ifPresent(id -> {
                for (FieldRow f : repo.liveFields(src.get().id())) {
                    if (f.bizId() == null) repo.insertField(id, null, f.key(), f.label(), f.type(), f.options(), f.required(), f.sortKey(), f.help());
                }
            });
        }
        seedDefaults(toProject);
    }

    // ---- changing

    @Transactional
    public FieldDef addField(UserPrincipal u, long projectId, ItemType type, String label, FieldType ft, Map<String, Object> options,
            boolean required, Long bizId) {
        return addField(u, projectId, type, label, ft, options, required, bizId, null);
    }

    @Transactional
    public FieldDef addBizField(UserPrincipal u, long projectId, ItemType type, long bizId, String label, FieldType ft,
            Map<String, Object> options, boolean required) {
        return addBizField(u, projectId, type, bizId, label, ft, options, required, null);
    }

    /** Keeps the field's 칸 설명. */
    @Transactional
    public FieldDef updateField(UserPrincipal u, long projectId, ItemType type, String key, String label, Map<String, Object> options,
            boolean required) {
        return updateField(u, projectId, type, key, label, options, required, null);
    }

    @Transactional
    public FieldDef addField(UserPrincipal u, long projectId, ItemType type, String label, FieldType ft, Map<String, Object> options,
            boolean required, Long bizId, String help) {
        requireScope(u, bizId);
        return insertField(projectId, type, label, ft, options, required, bizId, help);
    }

    /** 열 추가 from the grid: a field of one 업무, by ADMIN or a BA of that 업무. Otherwise {@link #addField}. */
    @Transactional
    public FieldDef addBizField(UserPrincipal u, long projectId, ItemType type, long bizId, String label, FieldType ft,
            Map<String, Object> options, boolean required, String help) {
        permissions.requireBizManager(u, bizId);
        return insertField(projectId, type, label, ft, options, required, bizId, help);
    }

    private FieldDef insertField(long projectId, ItemType type, String label, FieldType ft, Map<String, Object> options,
            boolean required, Long bizId, String helpText) {
        String l = requireLabel(label);
        String help = cleanHelp(helpText);
        if (ft == null) throw invalid("칸 유형을 고르세요.");
        Map<String, Object> opts = normalizeOptions(ft, options);
        if (bizId != null && !repo.bizInProject(projectId, bizId)) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "UNKNOWN_BIZ", "알 수 없는 업무입니다.");
        }
        TemplateRow t = require(projectId, type, true);
        String key = repo.insertNewField(t.id(), bizId, l, ft, opts, required, sortKey(repo.maxSortNumber(t.id()) + STEP), help);
        changed(projectId, type, t);
        return new FieldDef(key, l, ft, opts, required, bizId, help);
    }

    @Transactional
    public FieldDef updateField(UserPrincipal u, long projectId, ItemType type, String key, String label, Map<String, Object> options,
            boolean required, String help) {
        return changeField(projectId, type, key, f -> requireScope(u, f.bizId()), label, options, required, help);
    }

    /**
     * The grid's edit of an added column: only a field of a 업무 ({@code bizId}, when given, must be its 업무), by ADMIN or a
     * BA of that 업무; a project-wide field is 403. The type never changes here. Otherwise {@link #updateField}.
     */
    @Transactional
    public FieldDef updateBizField(UserPrincipal u, long projectId, ItemType type, Long bizId, String key, String label,
            Map<String, Object> options, Boolean required, String help) {
        requireBizRole(u);
        return changeField(projectId, type, key, f -> requireBizField(u, f, bizId), label, options, required, help);
    }

    /** {@code required} null keeps the current flag; {@code help} null keeps the current 칸 설명, blank clears it. */
    private FieldDef changeField(long projectId, ItemType type, String key, Consumer<FieldRow> guard, String label,
            Map<String, Object> options, Boolean requiredOrNull, String helpOrNull) {
        TemplateRow t = require(projectId, type, true);
        FieldRow f = field(t, key);
        guard.accept(f);
        String l = requireLabel(label);
        boolean required = requiredOrNull == null ? f.required() : requiredOrNull;
        Map<String, Object> opts = options == null ? f.options() : normalizeOptions(f.type(), options);
        String help = helpOrNull == null ? f.help() : cleanHelp(helpOrNull);
        repo.updateField(f.id(), l, opts, required, help);
        changed(projectId, type, t);
        return new FieldDef(key, l, f.type(), opts, required, f.bizId(), help);
    }

    /**
     * Changes a field's type while no live item of the type has a value for it (409 FIELD_IN_USE otherwise), or to a type
     * that keeps every value ({@link #keepsValues}). Options default to the current ones, so SELECT and MULTI_SELECT keep
     * their choices.
     */
    @Transactional
    public FieldDef changeType(UserPrincipal u, long projectId, ItemType type, String key, FieldType ft, Map<String, Object> options) {
        if (ft == null) throw invalid("칸 유형을 고르세요.");
        TemplateRow t = require(projectId, type, true);
        FieldRow f = field(t, key);
        requireScope(u, f.bizId());
        if (!keepsValues(f.type(), ft) && repo.fieldInUse(projectId, type, key)) {
            throw new ApiException(HttpStatus.CONFLICT, "FIELD_IN_USE", "값이 들어 있는 칸은 유형을 바꿀 수 없습니다. 새 칸을 만들어 쓰세요.");
        }
        return setType(projectId, type, t, f, ft, options);
    }

    /**
     * The grid's type change of an added column, under the rules of {@link #updateBizField}: only to a type that keeps every
     * value ({@link #keepsValues}), 400 otherwise.
     */
    @Transactional
    public FieldDef changeBizFieldType(UserPrincipal u, long projectId, ItemType type, Long bizId, String key, FieldType ft) {
        requireBizRole(u);
        if (ft == null) throw invalid("칸 유형을 고르세요.");
        TemplateRow t = require(projectId, type, true);
        FieldRow f = field(t, key);
        requireBizField(u, f, bizId);
        if (f.type() == ft) return new FieldDef(key, f.label(), ft, f.options(), f.required(), f.bizId(), f.help());
        if (!keepsValues(f.type(), ft)) throw invalid("짧은 글은 긴 글로, 선택은 다중 선택으로만 바꿀 수 있습니다.");
        return setType(projectId, type, t, f, ft, null);
    }

    /** TEXT to LONG_TEXT, SELECT to MULTI_SELECT: every value the field holds stays a value of the new type. */
    public static boolean keepsValues(FieldType from, FieldType to) {
        return from == to || (from == FieldType.TEXT && to == FieldType.LONG_TEXT) || (from == FieldType.SELECT && to == FieldType.MULTI_SELECT);
    }

    private FieldDef setType(long projectId, ItemType type, TemplateRow t, FieldRow f, FieldType ft, Map<String, Object> options) {
        Map<String, Object> opts = normalizeOptions(ft, options == null ? f.options() : options);
        repo.setFieldType(f.id(), ft, opts);
        if (f.type() == FieldType.SELECT && ft == FieldType.MULTI_SELECT) repo.wrapValues(projectId, type, f.key());
        changed(projectId, type, t);
        return new FieldDef(f.key(), f.label(), ft, opts, f.required(), f.bizId(), f.help());
    }

    /** A soft delete: stored item values stay in their JSON. */
    @Transactional
    public void deleteField(UserPrincipal u, long projectId, ItemType type, String key) {
        removeField(projectId, type, key, f -> requireScope(u, f.bizId()));
    }

    /** The grid's delete of an added column, under the rules of {@link #updateBizField}. Otherwise {@link #deleteField}. */
    @Transactional
    public void deleteBizField(UserPrincipal u, long projectId, ItemType type, Long bizId, String key) {
        requireBizRole(u);
        removeField(projectId, type, key, f -> requireBizField(u, f, bizId));
    }

    private void removeField(long projectId, ItemType type, String key, Consumer<FieldRow> guard) {
        TemplateRow t = require(projectId, type, true);
        FieldRow f = field(t, key);
        guard.accept(f);
        repo.softDelete(f.id(), clock.instant());
        changed(projectId, type, t);
    }

    /** Replaces the project-wide fields the 업무 hides. */
    @Transactional
    public void setHidden(UserPrincipal u, long projectId, ItemType type, long bizId, Set<String> keys) {
        u.require(Capability.REGISTER_TEAM);
        if (!repo.bizInProject(projectId, bizId)) throw new ApiException(HttpStatus.BAD_REQUEST, "UNKNOWN_BIZ", "알 수 없는 업무입니다.");
        TemplateRow t = require(projectId, type, true);
        Set<String> projectWide = new LinkedHashSet<>();
        repo.liveFields(t.id()).stream().filter(f -> f.bizId() == null).forEach(f -> projectWide.add(f.key()));
        for (String k : keys) if (!projectWide.contains(k)) throw invalid("숨길 수 없는 칸입니다: " + k);
        repo.replaceHidden(t.id(), bizId, keys);
        changed(projectId, type, t);
    }

    /**
     * P1: the statuses of the types with a workflow are fixed by code, {@code WORKFLOW_STATUSES} for those; so are those
     * of a type with a sign-off status (I1), {@code FIXED_STATUSES}. A 산출물's keep its {@link ItemType#done()} status,
     * {@code DONE_STATUS} otherwise.
     */
    @Transactional
    public void setStatuses(UserPrincipal u, long projectId, ItemType type, List<String> statuses) {
        u.require(Capability.PROJECT_SETTINGS);
        if (type.hasWorkflow()) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "WORKFLOW_STATUSES", type.label() + "의 상태는 진행 흐름이 정하므로 바꿀 수 없습니다.");
        }
        if (type.fixedStatuses()) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "FIXED_STATUSES", type.label() + "의 상태는 정해져 있어 바꿀 수 없습니다.");
        }
        List<String> clean = new ArrayList<>(new LinkedHashSet<>(
                (statuses == null ? List.<String>of() : statuses).stream().map(String::trim).filter(s -> !s.isEmpty()).toList()));
        if (type.kind() == ItemType.Kind.CHILD && !clean.isEmpty()) throw invalid("하위 항목은 상태를 갖지 않습니다.");
        if (type.done() != null && !clean.contains(type.done())) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "DONE_STATUS", type.label() + "의 상태에는 " + Josa.subject(type.done())
                    + " 있어야 합니다. 필수 칸을 다 채운 산출물만 이 상태가 되고 구현 진행이 이 상태를 셉니다.");
        }
        TemplateRow t = require(projectId, type, true);
        repo.setStatuses(t.id(), clean);
        changed(projectId, type, t);
    }

    /** The listed keys come first in that order; live fields not listed follow in their old order. */
    @Transactional
    public void reorder(UserPrincipal u, long projectId, ItemType type, List<String> keys) {
        u.require(Capability.PROJECT_SETTINGS);
        TemplateRow t = require(projectId, type, true);
        Map<String, FieldRow> live = new LinkedHashMap<>();
        repo.liveFields(t.id()).forEach(f -> live.put(f.key(), f));
        List<FieldRow> ordered = new ArrayList<>();
        for (String k : new LinkedHashSet<>(keys)) {
            FieldRow f = live.remove(k);
            if (f == null) throw invalid("알 수 없는 칸입니다: " + k);
            ordered.add(f);
        }
        ordered.addAll(live.values());
        int n = 0;
        for (FieldRow f : ordered) {
            n += STEP;
            repo.setSortKey(f.id(), sortKey(n));
        }
        changed(projectId, type, t);
    }

    // ---- helpers

    /** A field a 업무 added is that 업무's setting; a project-wide one is the project's, which every 업무 shows. */
    private static void requireScope(UserPrincipal u, Long bizId) {
        u.require(bizId == null ? Capability.PROJECT_SETTINGS : Capability.REGISTER_TEAM);
    }

    /** The biz endpoints are for ADMIN and BA only, whatever the field. */
    private static void requireBizRole(UserPrincipal u) {
        if (u.role() != Role.ADMIN && u.role() != Role.BA) throw Permissions.forbidden();
    }

    /** A field the biz endpoints may touch: added by a 업무 (the named one, if any) the user manages. */
    private void requireBizField(UserPrincipal u, FieldRow f, Long bizId) {
        if (f.bizId() == null || (bizId != null && !bizId.equals(f.bizId()))) throw Permissions.forbidden();
        permissions.requireBizManager(u, f.bizId());
    }

    void changed(long projectId, ItemType type, TemplateRow t) {
        events.publishEvent(new TemplateChangedEvent(projectId, type, repo.bumpVersion(t.id())));
    }

    private TemplateRow require(long projectId, ItemType type, boolean lock) {
        return repo.template(projectId, type, lock)
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "템플릿을 찾을 수 없습니다."));
    }

    private FieldRow field(TemplateRow t, String key) {
        return repo.liveField(t.id(), key).orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "칸을 찾을 수 없습니다."));
    }

    static String sortKey(int n) {
        return "%08d".formatted(n);
    }

    /** The longest 칸 설명: one caption under an input, plain text. */
    static final int MAX_HELP = 200;

    /** The 칸 설명 as kept: trimmed, null when blank; 400 over {@value #MAX_HELP} characters. */
    private static String cleanHelp(String help) {
        if (help == null || help.isBlank()) return null;
        String h = help.strip();
        if (h.length() > MAX_HELP) throw invalid("칸 설명은 " + MAX_HELP + "자까지 쓸 수 있습니다.");
        return h;
    }

    private static String requireLabel(String label) {
        if (label == null || label.isBlank()) throw invalid("칸 이름을 입력하세요.");
        return label.trim();
    }

    /** SELECT and MULTI_SELECT keep a cleaned, non-empty choice list; ITEM_REF keeps a valid refType; others have none. */
    private static Map<String, Object> normalizeOptions(FieldType ft, Map<String, Object> options) {
        Map<String, Object> in = options == null ? Map.of() : options;
        switch (ft) {
            case SELECT, MULTI_SELECT -> {
                List<String> choices = new ArrayList<>();
                if (in.get("choices") instanceof java.util.Collection<?> c) {
                    for (Object o : c) {
                        String s = o == null ? "" : o.toString().trim();
                        if (!s.isEmpty() && !choices.contains(s)) choices.add(s);
                    }
                }
                if (choices.isEmpty()) throw invalid("선택지를 하나 이상 입력하세요.");
                return Map.of("choices", choices);
            }
            case ITEM_REF -> {
                try {
                    return Map.of("refType", ItemType.valueOf(String.valueOf(in.get("refType"))).name());
                } catch (IllegalArgumentException e) {
                    throw invalid("참조할 항목 유형을 고르세요.");
                }
            }
            default -> {
                return Map.of();
            }
        }
    }

    private static ApiException invalid(String message) {
        return new ApiException(HttpStatus.BAD_REQUEST, "INVALID_REQUEST", message);
    }
}
