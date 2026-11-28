package req.template;

import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import req.auth.Capability;
import req.auth.UserPrincipal;
import req.common.ApiException;
import req.meta.ItemType;
import req.template.TemplateRepository.CopyRow;
import req.template.TemplateRepository.FieldRow;
import req.template.TemplateRepository.TemplateRow;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.json.JsonMapper;

/**
 * 다른 업무에서 복사 (F45): one 업무's settings of each chosen item type, the common fields it hides and the fields it added,
 * made the same in another 업무 of the project in one step, kept as one history row that undo takes back. Statuses are the
 * project's, one list for every 업무, so a copy never touches them. Nothing of the target is deleted: its own fields stay.
 */
@Service
public class TemplateCopies {

    static final int HISTORY = 20;

    public record FieldRef(String key, String label) {}

    /**
     * What a copy changes in the target for one item type: the common fields it hides, those it shows again, the source's
     * fields it adds (a field the target has under the same name, or one copied from the same field, is left as it is), and
     * the target's own fields, kept. Stored as applied: {@code add} with the keys the new fields took.
     */
    public record TypeChange(ItemType type, List<FieldRef> hide, List<FieldRef> show, List<FieldDef> add, List<String> own) {
        boolean empty() {
            return hide.isEmpty() && show.isEmpty() && add.isEmpty();
        }
    }

    public record Named(long id, String name) {}

    /** A field undo would take off the 업무's lists, and the items of the 업무 holding a value in it. */
    public record Filled(ItemType type, String key, String label, int filled) {}

    /** What undo would take off, asked before it: {@code filled} counts each item once, whichever of the fields it fills. */
    public record UndoAsk(int filled, List<Filled> fields) {}

    /** {@code id} null: the target already matched, nothing was written. */
    public record Copy(Long id, Named from, Named to, Named by, Instant at, Named undoneBy, Instant undoneAt, List<TypeChange> changes) {}

    private final TemplateRepository repo;
    private final TemplateService templates;
    private final JsonMapper json;
    private final Clock clock;

    TemplateCopies(TemplateRepository repo, TemplateService templates, JsonMapper json, Clock clock) {
        this.repo = repo;
        this.templates = templates;
        this.json = json;
        this.clock = clock;
    }

    /** The types the copy would change, in the menu's order. */
    @Transactional(readOnly = true)
    public List<TypeChange> preview(UserPrincipal u, long projectId, long from, long to) {
        check(u, projectId, from, to);
        List<TypeChange> out = new ArrayList<>();
        for (ItemType type : ItemType.values()) {
            repo.template(projectId, type, false).map(t -> plan(type, t, from, to)).filter(c -> !c.empty()).ifPresent(out::add);
        }
        return out;
    }

    /** Each chosen type planned again under its lock, in the menu's order (the lock order of every copy and undo). */
    @Transactional
    public Copy copy(UserPrincipal u, long projectId, long from, long to, Set<ItemType> types) {
        check(u, projectId, from, to);
        List<TypeChange> applied = new ArrayList<>();
        for (ItemType type : ItemType.values()) {
            if (!types.contains(type)) continue;
            TemplateRow t = repo.template(projectId, type, true).orElse(null);
            if (t == null) continue;
            List<FieldRow> live = repo.liveFields(t.id());
            TypeChange c = plan(type, live, repo.hidden(t.id(), from), repo.hidden(t.id(), to), from, to);
            if (c.empty()) continue;
            Map<String, String> origins = live.stream().collect(Collectors.toMap(FieldRow::key, FieldRow::origin));
            Set<String> hidden = new LinkedHashSet<>(repo.hidden(t.id(), to));
            c.show().forEach(f -> hidden.remove(f.key()));
            c.hide().forEach(f -> hidden.add(f.key()));
            repo.replaceHidden(t.id(), to, hidden);
            int n = repo.maxSortNumber(t.id());
            List<FieldDef> added = new ArrayList<>();
            for (FieldDef f : c.add()) {
                n += TemplateService.STEP;
                String key = repo.insertNewField(t.id(), to, f.label(), f.type(), f.options(), f.required(), TemplateService.sortKey(n), f.help());
                repo.setCopiedFrom(t.id(), key, origins.get(f.key()));
                added.add(new FieldDef(key, f.label(), f.type(), f.options(), f.required(), to, f.help()));
            }
            templates.changed(projectId, type, t);
            applied.add(new TypeChange(type, c.hide(), c.show(), added, List.of()));
        }
        if (applied.isEmpty()) return new Copy(null, null, null, null, null, null, null, List.of());
        return view(repo.copy(projectId, repo.insertCopy(projectId, from, to, applied, u.id(), clock.instant()), false).orElseThrow());
    }

    /** The copies into the 업무, newest first. */
    @Transactional(readOnly = true)
    public List<Copy> list(UserPrincipal u, long projectId, long bizId) {
        u.require(Capability.REGISTER_TEAM);
        return repo.copies(projectId, bizId, HISTORY).stream().map(this::view).toList();
    }

    /** The fields undo would delete that are still live, and how many items of the 업무 hold a value in them. Nothing for an undone copy. */
    @Transactional(readOnly = true)
    public UndoAsk undoAsk(UserPrincipal u, long projectId, long id) {
        u.require(Capability.REGISTER_TEAM);
        CopyRow row = repo.copy(projectId, id, false)
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "복사 기록을 찾을 수 없습니다."));
        if (row.undoneAt() != null) return new UndoAsk(0, List.of());
        int total = 0;
        List<Filled> fields = new ArrayList<>();
        for (TypeChange c : changes(row)) {
            TemplateRow t = repo.template(projectId, c.type(), false).orElse(null);
            if (t == null) continue;
            List<FieldRow> live = c.add().stream().flatMap(f -> repo.liveField(t.id(), f.key()).stream()).toList();
            if (live.isEmpty()) continue;
            Map<String, Integer> filled = repo.filled(projectId, c.type(), row.toBiz(), live.stream().map(FieldRow::key).toList());
            live.forEach(f -> fields.add(new Filled(c.type(), f.key(), f.label(), filled.getOrDefault(f.key(), 0))));
            total += filled.get("");
        }
        return new UndoAsk(total, fields);
    }

    /**
     * Shows what the copy hid, hides again what it showed (a common field still live), deletes the fields it added, and
     * nothing else: a later change of the same 업무 stays. An undone copy is left as it is.
     */
    @Transactional
    public Copy undo(UserPrincipal u, long projectId, long id) {
        u.require(Capability.REGISTER_TEAM);
        CopyRow row = repo.copy(projectId, id, true)
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "복사 기록을 찾을 수 없습니다."));
        if (row.undoneAt() != null) return view(row);
        Instant now = clock.instant();
        List<TypeChange> changes = changes(row).stream().sorted(Comparator.comparing(TypeChange::type)).toList();
        for (TypeChange c : changes) {
            TemplateRow t = repo.template(projectId, c.type(), true).orElse(null);
            if (t == null) continue;
            List<FieldRow> live = repo.liveFields(t.id());
            Set<String> common = live.stream().filter(f -> f.bizId() == null).map(FieldRow::key).collect(Collectors.toSet());
            Set<String> hidden = new LinkedHashSet<>(repo.hidden(t.id(), row.toBiz()));
            c.hide().forEach(f -> hidden.remove(f.key()));
            c.show().stream().filter(f -> common.contains(f.key())).forEach(f -> hidden.add(f.key()));
            repo.replaceHidden(t.id(), row.toBiz(), hidden);
            for (FieldDef f : c.add()) repo.liveField(t.id(), f.key()).ifPresent(r -> repo.softDelete(r.id(), now));
            templates.changed(projectId, c.type(), t);
        }
        repo.markUndone(id, u.id(), now);
        return view(repo.copy(projectId, id, false).orElseThrow());
    }

    private TypeChange plan(ItemType type, TemplateRow t, long from, long to) {
        return plan(type, repo.liveFields(t.id()), repo.hidden(t.id(), from), repo.hidden(t.id(), to), from, to);
    }

    /**
     * What making {@code to} like {@code from} changes, from the template's live fields and each 업무's hidden keys. Two 업무's
     * fields are the same when they share a name or the field a copy chain started from.
     */
    static TypeChange plan(ItemType type, List<FieldRow> live, Set<String> fromHidden, Set<String> toHidden, long from, long to) {
        List<FieldRef> hide = new ArrayList<>();
        List<FieldRef> show = new ArrayList<>();
        for (FieldRow f : live) {
            if (f.bizId() != null) continue;
            boolean a = fromHidden.contains(f.key());
            boolean b = toHidden.contains(f.key());
            if (a && !b) hide.add(new FieldRef(f.key(), f.label()));
            if (b && !a) show.add(new FieldRef(f.key(), f.label()));
        }
        Set<String> fromNames = names(live, from, FieldRow::label);
        Set<String> toNames = names(live, to, FieldRow::label);
        Set<String> fromOrigins = names(live, from, FieldRow::origin);
        Set<String> toOrigins = names(live, to, FieldRow::origin);
        List<FieldDef> add = live.stream()
                .filter(f -> f.bizId() != null && f.bizId() == from && !toNames.contains(f.label()) && !toOrigins.contains(f.origin()))
                .map(FieldRow::def).toList();
        List<String> own = live.stream()
                .filter(f -> f.bizId() != null && f.bizId() == to && !fromNames.contains(f.label()) && !fromOrigins.contains(f.origin()))
                .map(FieldRow::label).toList();
        return new TypeChange(type, hide, show, add, own);
    }

    private static Set<String> names(List<FieldRow> live, long bizId, Function<FieldRow, String> by) {
        return live.stream().filter(f -> f.bizId() != null && f.bizId() == bizId).map(by).collect(Collectors.toSet());
    }

    private void check(UserPrincipal u, long projectId, long from, long to) {
        u.require(Capability.REGISTER_TEAM);
        if (from == to) throw new ApiException(HttpStatus.BAD_REQUEST, "SAME_BIZ", "다른 업무를 고르세요.");
        if (!repo.bizInProject(projectId, from) || !repo.bizInProject(projectId, to)) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "UNKNOWN_BIZ", "알 수 없는 업무입니다.");
        }
    }

    private List<TypeChange> changes(CopyRow row) {
        return json.readValue(row.changes(), new TypeReference<List<TypeChange>>() {});
    }

    private Copy view(CopyRow r) {
        return new Copy(r.id(), new Named(r.fromBiz(), r.fromName()), new Named(r.toBiz(), r.toName()), new Named(r.by(), r.byName()), r.at(),
                r.undoneBy() == null ? null : new Named(r.undoneBy(), r.undoneByName()), r.undoneAt(), changes(r));
    }
}
