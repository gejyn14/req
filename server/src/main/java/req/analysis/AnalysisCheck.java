package req.analysis;

import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Collection;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.stereotype.Component;
import req.analysis.AnalysisPlan.Planned;
import req.analysis.AnalysisPlan.PlannedChild;
import req.analysis.AnalysisPlan.PlannedDoc;
import req.analysis.AnalysisUpload.Entry;
import req.analysis.AnalysisUpload.Problem;
import req.analysis.AnalysisUpload.Ref;
import req.auth.UserPrincipal;
import req.common.Josa;
import req.link.LinkCells;
import req.link.LinkColumn;
import req.meta.ItemType;
import req.meta.LinkType;
import req.project.Permissions;
import req.template.CoreContext;
import req.template.FieldCoercer;
import req.template.FieldDef;
import req.template.FieldValueException;
import req.template.ResolvedTemplate;
import req.template.RichText;
import req.template.TemplateContexts;
import req.template.TemplateService;

/**
 * Checks a whole 현행 분석 file before anything is written, and turns it into the plan the run writes. Every problem
 * names the file, the item (its code, or its place) and the field, in words a person who wrote the tool can act on.
 */
@Component
class AnalysisCheck {

    static final String FORMAT = "req-analysis/1";
    /** Top-level items one file may hold (one 업무 of 2,000 화면 is the size planned for). */
    static final int MAX_ITEMS = 20_000;
    /** Rows one file may write: items and their child rows. */
    static final int MAX_ROWS = 200_000;
    /** Problems kept: past this the check stops listing them. */
    static final int MAX_PROBLEMS = 5_000;

    /** What a 현행 분석 documents: the 산출물 of systems as they are. 단위테스트 and requirements are written by people. */
    static final Set<ItemType> TYPES = EnumSet.of(ItemType.ENTITY, ItemType.SCREEN, ItemType.PROCESS, ItemType.PROGRAM, ItemType.INTERFACE,
            ItemType.TABLE);
    /** 사용·매핑 and the other links between 산출물; a link to a requirement would make an item 변경. */
    static final Set<LinkType> LINKS = EnumSet.of(LinkType.USES, LinkType.MAPS, LinkType.DESCRIBES, LinkType.ERD_REL);

    record Result(AnalysisPlan plan, List<Problem> problems) {}

    private final TemplateService templates;
    private final TemplateContexts contexts;
    private final Permissions permissions;
    private final AnalysisRepository repo;

    AnalysisCheck(TemplateService templates, TemplateContexts contexts, Permissions permissions, AnalysisRepository repo) {
        this.templates = templates;
        this.contexts = contexts;
        this.permissions = permissions;
        this.repo = repo;
    }

    Result check(UserPrincipal u, long projectId, AnalysisUpload up) {
        Run run = new Run(u, projectId, up);
        return run.check();
    }

    private final class Run {
        final UserPrincipal u;
        final long projectId;
        final AnalysisUpload up;
        final List<Problem> problems = new ArrayList<>();
        final CoreContext lookups;
        final Map<String, ResolvedTemplate> resolved = new HashMap<>();
        final Map<Long, Boolean> manages = new HashMap<>();

        Run(UserPrincipal u, long projectId, AnalysisUpload up) {
            this.u = u;
            this.projectId = projectId;
            this.up = up;
            this.lookups = contexts.forProject(projectId, List.of());
            problems.addAll(up.problems());
        }

        Result check() {
            String file = up.fileName() == null ? "" : up.fileName();
            if (!FORMAT.equals(up.format())) problem(file, "", "format", "format은 " + FORMAT + "이어야 합니다.");
            String label = null;
            try {
                label = "현행 분석 " + LocalDate.parse(up.analyzedAt() == null ? "" : up.analyzedAt());
            } catch (DateTimeParseException e) {
                problem(file, "", "analyzedAt", "analyzedAt은 2026-12-01처럼 날짜로 적습니다.");
            }
            if (up.items().isEmpty()) problem(file, "", "items", "항목이 없습니다.");
            if (up.items().size() > MAX_ITEMS) problem(file, "", "items", "한 파일에 항목은 " + MAX_ITEMS + "개까지입니다.");
            int rows = up.items().size();
            for (Entry e : up.items()) rows += e.children().size();
            if (rows > MAX_ROWS) problem(file, "", "items", "한 파일에 하위 행까지 " + MAX_ROWS + "행까지입니다.");
            if (!problems.isEmpty() && (label == null || up.items().size() > MAX_ITEMS || rows > MAX_ROWS)) return new Result(null, cap());

            // First the item each entry is: its type, 업무 and code, so links and chips may name items the file makes.
            List<Head> heads = new ArrayList<>();
            Map<String, Head> byKey = new HashMap<>();
            Map<String, List<Head>> byCode = new HashMap<>();
            for (int i = 0; i < up.items().size(); i++) {
                Head h = head(up.items().get(i), i);
                heads.add(h);
                if (h.type == null || h.code == null) continue;
                Head was = byKey.putIfAbsent(key(h.type, h.code), h);
                if (was != null) {
                    problem(h, "code", "파일 안에 같은 " + h.type.label() + " 코드가 또 있습니다: " + h.code + " (" + was.where + ").");
                    h.bad = true;
                    continue;
                }
                byCode.computeIfAbsent(h.code, k -> new ArrayList<>()).add(h);
            }
            Map<String, AnalysisRepository.Existing> existing = new HashMap<>();
            Map<ItemType, Set<String>> codesByType = new HashMap<>();
            for (Head h : heads) if (h.type != null && h.code != null) codesByType.computeIfAbsent(h.type, k -> new HashSet<>()).add(h.code);
            codesByType.forEach((type, codes) -> repo.existing(projectId, type, codes).forEach(x -> existing.put(key(type, x.code()), x)));
            Set<String> named = new HashSet<>();
            for (Entry e : up.items()) {
                for (Object v : e.links().values()) named.addAll(codes(v));
                if (e.document() != null) for (Ref r : e.document().refs()) if (r.code() != null) named.add(r.code());
            }
            Map<String, List<ItemType>> live = repo.liveTypesByCode(projectId, named);

            List<Planned> planned = new ArrayList<>();
            for (Head h : heads) {
                if (h.type == null || h.code == null || h.biz == null || h.bad) continue;
                AnalysisRepository.Existing x = existing.get(key(h.type, h.code));
                if (x != null && x.bizId() != null && x.bizId() != h.biz) {
                    problem(h, "biz", "이 코드는 다른 업무의 " + h.type.label() + "입니다: " + h.code + ".");
                    continue;
                }
                Planned p = item(h, x != null, byCode, live);
                if (p != null) planned.add(p);
            }
            if (!problems.isEmpty()) return new Result(null, cap());
            return new Result(new AnalysisPlan(label, planned), List.of());
        }

        /** An entry's type, 업무 and code, each checked. */
        private Head head(Entry e, int i) {
            Head h = new Head(e, i);
            h.type = type(e.type());
            if (h.type == null) problem(h, "type", e.type() == null || e.type().isBlank() ? "type이 없습니다."
                    : "가져올 수 없는 유형입니다: " + e.type() + ". 화면, 프로세스명세서, 프로그램, 인터페이스, 테이블, 엔터티를 가져옵니다.");
            String code = e.code() == null ? null : e.code().trim();
            if (code == null || code.isEmpty()) problem(h, "code", "code가 없습니다.");
            else {
                try {
                    h.code = (String) FieldCoercer.coerceCore("code", code, lookups);
                } catch (FieldValueException ex) {
                    problem(h, "code", ex.getMessage());
                }
            }
            if (e.biz() == null || e.biz().isBlank()) problem(h, "biz", "biz(업무)가 없습니다.");
            else {
                try {
                    h.biz = (Long) FieldCoercer.coerceCore("biz", e.biz(), lookups);
                } catch (FieldValueException ex) {
                    problem(h, "biz", ex.getMessage());
                }
                if (h.biz != null && !manages.computeIfAbsent(h.biz, b -> permissions.canManageBiz(u, b))) {
                    problem(h, "biz", "이 업무의 항목을 가져올 권한이 없습니다: " + e.biz() + ". 관리자나 이 업무의 BA가 가져옵니다.");
                    h.biz = null;
                }
            }
            return h;
        }

        private Planned item(Head h, boolean exists, Map<String, List<Head>> byCode, Map<String, List<ItemType>> live) {
            Entry e = h.entry;
            int before = problems.size();
            Map<String, Object> values = new LinkedHashMap<>();
            String name = e.name() == null ? null : e.name().trim();
            if (name == null || name.isEmpty()) problem(h, "name", "name(이름)이 없습니다.");
            else values.put("name", name);
            if (e.system() != null && !e.system().isBlank()) {
                try {
                    values.put("system", FieldCoercer.coerceCore("system", e.system(), lookups));
                } catch (FieldValueException ex) {
                    problem(h, "system", ex.getMessage());
                }
            }
            ResolvedTemplate t = template(h.type, h.biz);
            fields(h, t, e.fields(), values, !exists, null);

            List<PlannedChild> children = new ArrayList<>();
            ItemType childType = childOf(h.type);
            if (!e.children().isEmpty() && childType == null) problem(h, "children", h.type.label() + "에는 하위 행이 없습니다.");
            if (childType != null) {
                ResolvedTemplate ct = template(childType, h.biz);
                Set<String> seen = new HashSet<>();
                for (int c = 0; c < e.children().size(); c++) {
                    AnalysisUpload.Child ch = e.children().get(c);
                    String where = "children[" + c + "]";
                    String code = ch.code() == null ? null : ch.code().trim();
                    if (code == null || code.isEmpty()) {
                        problem(h, where + ".code", childType.label() + "의 code가 없습니다.");
                        continue;
                    }
                    try {
                        code = (String) FieldCoercer.coerceCore("code", code, lookups);
                    } catch (FieldValueException ex) {
                        problem(h, where + ".code", ex.getMessage());
                        continue;
                    }
                    if (!seen.add(code)) {
                        problem(h, where + ".code", "같은 " + childType.label() + " 코드가 또 있습니다: " + code + ".");
                        continue;
                    }
                    Map<String, Object> cv = new LinkedHashMap<>();
                    String cn = ch.name() == null ? null : ch.name().trim();
                    if (cn == null || cn.isEmpty()) problem(h, where + ".name", childType.label() + " " + code + "의 name(이름)이 없습니다.");
                    else cv.put("name", cn);
                    fields(h, ct, ch.fields(), cv, false, where + " " + code);
                    children.add(new PlannedChild(childType, code, cv));
                }
            }

            Map<String, List<String>> links = new LinkedHashMap<>();
            e.links().forEach((k, v) -> {
                LinkColumn col = column(h.type, k);
                if (col == null) {
                    problem(h, "links." + k, h.type.label() + "에 없는 연결입니다: " + k + ". " + columnsOf(h.type) + " 가운데 하나를 씁니다.");
                    return;
                }
                List<String> codes = codes(v);
                Set<ItemType> others = col.others(h.type);
                for (String code : codes) {
                    boolean found = byCode.getOrDefault(code, List.of()).stream().anyMatch(o -> others.contains(o.type))
                            || live.getOrDefault(code, List.of()).stream().anyMatch(others::contains);
                    if (!found) problem(h, "links." + k, col.label() + "의 코드를 찾을 수 없습니다: " + code + ". 이 파일에도 프로젝트에도 없습니다.");
                }
                links.put(col.key(), codes);
            });

            PlannedDoc doc = null;
            if (e.document() != null) {
                if (!t.document()) problem(h, "document", h.type.label() + "에는 문서가 없습니다.");
                else doc = document(h, e.document(), byCode, live);
            }
            if (problems.size() > before) return null;
            return new Planned(h.where, h.type, h.biz, h.code, values, children, links, doc);
        }

        /** Each field by its key or its label, coerced as a cell edit would; required ones a new row must give. */
        private void fields(Head h, ResolvedTemplate t, Map<String, Object> given, Map<String, Object> values, boolean isNew, String child) {
            String prefix = child == null ? "fields." : child + " fields.";
            Map<String, FieldDef> byName = new HashMap<>();
            for (FieldDef f : t.fields()) {
                byName.put(f.key(), f);
                byName.putIfAbsent(f.label(), f);
            }
            Set<String> set = new HashSet<>();
            given.forEach((k, raw) -> {
                FieldDef f = byName.get(k == null ? "" : k.trim());
                if (f == null) {
                    problem(h, prefix + k, "템플릿에 없는 칸입니다: " + k + ".");
                    return;
                }
                if (raw == null || raw instanceof String s && s.isBlank()) return;
                try {
                    Object v = FieldCoercer.coerce(f, input(raw), lookups);
                    if (v == null) return;
                    values.put("fields." + f.key(), v);
                    set.add(f.key());
                } catch (FieldValueException ex) {
                    problem(h, prefix + k, f.label() + ": " + ex.getMessage());
                } catch (RuntimeException ex) {
                    problem(h, prefix + k, f.label() + ": 값을 읽을 수 없습니다.");
                }
            });
            if (!isNew) return;
            for (FieldDef f : t.fields()) {
                if (f.required() && !set.contains(f.key())) problem(h, prefix + f.key(), "필수 칸이 비어 있습니다: " + f.label() + ".");
            }
        }

        private PlannedDoc document(Head h, AnalysisUpload.Document d, Map<String, List<Head>> byCode, Map<String, List<ItemType>> live) {
            String field = d.file() == null || d.file().isBlank() ? "document" : "document " + d.file();
            if (d.doc() == null) {
                problem(h, field, "문서를 읽지 못했습니다.");
                return null;
            }
            try {
                Map<Long, Long> placeholder = new HashMap<>();
                for (Ref r : d.refs()) placeholder.put(r.id(), 1L); // the check of a chip's id wants a real one
                RichText.document(AnalysisRunner.substitute(d.doc(), placeholder));
            } catch (RuntimeException ex) {
                problem(h, field, "문서를 읽지 못했습니다: " + ex.getMessage());
                return null;
            }
            for (Ref r : d.refs()) {
                ItemType type = r.type() == null ? null : anyType(r.type());
                if (type == null || r.code() == null) {
                    problem(h, field, "문서의 항목 링크를 읽을 수 없습니다: item:" + r.type() + "/" + r.code() + ".");
                    continue;
                }
                boolean found = byCode.getOrDefault(r.code(), List.of()).stream().anyMatch(o -> o.type == type)
                        || live.getOrDefault(r.code(), List.of()).contains(type);
                if (!found) problem(h, field, "문서가 가리키는 " + Josa.object(type.label()) + " 찾을 수 없습니다: " + r.code() + ".");
            }
            String md = d.markdown() == null ? "" : d.markdown();
            return new PlannedDoc(d.doc(), md, d.refs(), sha256(md));
        }

        private ResolvedTemplate template(ItemType type, long bizId) {
            return resolved.computeIfAbsent(type.name() + ":" + bizId, k -> templates.resolve(projectId, type, bizId));
        }

        private void problem(Head h, String field, String message) {
            problem(h.file, h.where, field, message);
        }

        private void problem(String file, String item, String field, String message) {
            if (problems.size() < MAX_PROBLEMS) problems.add(new Problem(file, item, field, message));
        }

        private List<Problem> cap() {
            return problems.size() > MAX_PROBLEMS ? problems.subList(0, MAX_PROBLEMS) : problems;
        }
    }

    /** An entry while checked; {@code where}: its code, else its place in its file. */
    private static final class Head {
        final Entry entry;
        final String file;
        final String where;
        ItemType type;
        String code;
        Long biz;
        boolean bad;

        Head(Entry e, int i) {
            this.entry = e;
            this.file = e.file() == null ? "" : e.file();
            int at = e.index() == null ? i : e.index();
            this.where = e.code() != null && !e.code().isBlank() ? e.code().trim() : "items[" + at + "]";
        }
    }

    private static String key(ItemType type, String code) {
        return type.name() + "\u0000" + code;
    }

    /** A type the file may hold, by its code (SCREEN) or its label (화면). */
    static ItemType type(String s) {
        ItemType t = anyType(s);
        return t != null && TYPES.contains(t) ? t : null;
    }

    static ItemType anyType(String s) {
        if (s == null) return null;
        String v = s.trim();
        for (ItemType t : ItemType.values()) if (t.name().equalsIgnoreCase(v) || t.label().equals(v)) return t;
        return null;
    }

    static ItemType childOf(ItemType type) {
        for (ItemType t : ItemType.values()) if (t.parent() == type) return t;
        return null;
    }

    /** The link column of a list of {@code type} by its key ({@code link:USES:out}) or its header (사용). */
    static LinkColumn column(ItemType type, String k) {
        if (k == null) return null;
        String v = k.trim();
        LinkColumn parsed = LinkColumn.parse(v);
        if (parsed != null) return LINKS.contains(parsed.type()) && parsed.fits(type) ? parsed : null;
        for (LinkColumn c : columns(type)) if (c.label().equals(v)) return c;
        return null;
    }

    static List<LinkColumn> columns(ItemType type) {
        List<LinkColumn> out = new ArrayList<>();
        for (LinkType lt : LINKS) {
            LinkColumn o = new LinkColumn(lt, true);
            if (o.fits(type)) out.add(o);
            if (!lt.lateral()) {
                LinkColumn i = new LinkColumn(lt, false);
                if (i.fits(type)) out.add(i);
            }
        }
        return out;
    }

    private static String columnsOf(ItemType type) {
        List<String> names = columns(type).stream().map(LinkColumn::label).toList();
        return names.isEmpty() ? "(없음)" : String.join(", ", names);
    }

    /** Codes as a list, or as one text split as a link cell splits it. */
    static List<String> codes(Object v) {
        List<String> out = new ArrayList<>();
        if (v instanceof Collection<?> c) {
            for (Object o : c) if (o != null && !String.valueOf(o).isBlank()) out.add(String.valueOf(o).trim());
        } else if (v != null) {
            out.addAll(LinkCells.parse(String.valueOf(v)));
        }
        return out.stream().distinct().toList();
    }

    /** What the coercer gets: a JSON number as a decimal, a list as is, anything else as text. */
    private static Object input(Object raw) {
        if (raw instanceof Number n && !(raw instanceof BigDecimal)) return new BigDecimal(n.toString());
        return raw;
    }

    static String sha256(String s) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(s.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
