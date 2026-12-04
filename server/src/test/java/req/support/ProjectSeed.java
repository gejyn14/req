package req.support;

import java.util.ArrayList;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.Set;
import java.util.function.IntUnaryOperator;
import org.springframework.jdbc.core.simple.JdbcClient;
import req.auth.UserPrincipal;
import req.meta.FieldType;
import req.meta.ItemType;
import req.project.ProjectService;
import req.template.TemplateService;
import tools.jackson.databind.json.JsonMapper;

/**
 * U1's 50,050-item project with about 150,000 links, written straight to the database in a few multi-row inserts, for
 * the timing tests. The same random seed gives the same project every run. Items have owners: {@value #OWNERS_PER_BIZ}
 * people per 업무, each top-level item one of its 업무's people at random, each child its parent's.
 */
public final class ProjectSeed {

    private static final String DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
    private static final Map<ItemType, Integer> TOP = new EnumMap<>(Map.of(ItemType.GOAL, 50, ItemType.BIZ_REQ, 1_000, ItemType.BA_REQ, 1_000,
            ItemType.ENTITY, 1_000, ItemType.SCREEN, 4_000, ItemType.PROGRAM, 8_000, ItemType.INTERFACE, 500, ItemType.TABLE, 1_500,
            ItemType.UNIT_TEST, 4_000));
    /** The default templates' required fields (DefaultTemplates). */
    private static final Map<ItemType, List<String>> REQUIRED = new EnumMap<>(Map.ofEntries(Map.entry(ItemType.BIZ_REQ, List.of("content")),
            Map.entry(ItemType.BA_REQ, List.of("content")), Map.entry(ItemType.ENTITY, List.of("description")),
            Map.entry(ItemType.SCREEN, List.of("screen_type", "content")), Map.entry(ItemType.SCREEN_IO, List.of("io")),
            Map.entry(ItemType.PROGRAM, List.of("program_type", "description")), Map.entry(ItemType.PROGRAM_IO, List.of("io")),
            Map.entry(ItemType.INTERFACE, List.of("sender", "receiver", "method")), Map.entry(ItemType.TABLE_COLUMN, List.of("data_type")),
            Map.entry(ItemType.UNIT_TEST, List.of("scenario", "expected"))));
    /** Hub tables (공통코드 and the like) and how many programs use each. */
    public static final int[] HUB_USERS = {6_000, 4_000, 3_000, 2_500, 2_000};
    private static final int COMMON_PROGRAMS = 200;
    public static final int OWNERS_PER_BIZ = 25;

    private final JdbcClient jdbc;
    private final JsonMapper json;
    private final ProjectService projects;
    private final TemplateService templates;
    private final UserPrincipal admin;
    private final long p;
    private final Random rnd = new Random(42);
    private final Map<ItemType, List<Long>> ids = new EnumMap<>(ItemType.class);
    private List<Long> bizIds;
    private List<Long> systemIds;

    public ProjectSeed(JdbcClient jdbc, JsonMapper json, ProjectService projects, TemplateService templates, UserPrincipal admin, long projectId) {
        this.jdbc = jdbc;
        this.json = json;
        this.projects = projects;
        this.templates = templates;
        this.admin = admin;
        this.p = projectId;
    }

    /** The live items of the type, in insertion order. */
    public List<Long> ids(ItemType type) {
        return ids.get(type);
    }

    /**
     * 10 업무 and 3 systems; 2,050 requirements, 20,000 산출물 and 29,000 children; 20% of 산출물 신규, 30% of items with
     * a required field empty. One 업무 hides a required field of 화면 and one adds a required field to 프로그램. Then the
     * links, then {@code SEED_PROCESS_SPECS} 프로세스명세서 (none when unset), then the owners.
     */
    public void seed() {
        bizIds = new ArrayList<>();
        for (int i = 0; i < 10; i++) bizIds.add(projects.createBiz(p, "B" + i, "업무 " + i).id());
        systemIds = new ArrayList<>();
        for (int i = 0; i < 3; i++) systemIds.add(projects.createSystem(p, "현행 시스템 " + i).id());
        templates.setHidden(admin, p, ItemType.SCREEN, bizIds.get(1), Set.of("content"));
        templates.addBizField(admin, p, ItemType.PROGRAM, bizIds.get(2), "배치 주기", FieldType.TEXT, Map.of(), true);

        var top = new Rows();
        TOP.forEach((type, n) -> {
            for (int i = 0; i < n; i++) {
                boolean deliverable = type.kind() == ItemType.Kind.DELIVERABLE;
                top.add(type, null, code(type, i), i, bizIds.get(i % 10), deliverable || type == ItemType.BA_REQ ? system() : null,
                        deliverable && rnd.nextDouble() < 0.2 ? "NEW" : "CURRENT");
            }
        });
        top.insert();
        Map<String, Long> byCode = new HashMap<>();
        jdbc.sql("select id, item_type, code from item where project_id = ? and parent_id is null order by id").param(p).query(rs -> {
            byCode.put(rs.getString(2) + ":" + rs.getString(3), rs.getLong(1));
        });
        TOP.forEach((type, n) -> {
            List<Long> list = new ArrayList<>();
            for (int i = 0; i < n; i++) list.add(byCode.get(type.name() + ":" + code(type, i)));
            ids.put(type, list);
        });

        var children = new Rows();
        Map<Long, String[]> parentFacts = new HashMap<>();
        jdbc.sql("select id, biz_id, origin from item where project_id = ? and parent_id is null").param(p).query(rs -> {
            parentFacts.put(rs.getLong(1), new String[] {rs.getString(2), rs.getString(3)});
        });
        addChildren(children, parentFacts, ItemType.SCREEN, ItemType.SCREEN_IO, i -> 3);
        addChildren(children, parentFacts, ItemType.PROGRAM, ItemType.PROGRAM_IO, i -> 1);
        addChildren(children, parentFacts, ItemType.TABLE, ItemType.TABLE_COLUMN, i -> 5);
        addChildren(children, parentFacts, ItemType.ENTITY, ItemType.ENTITY_ATTR, i -> 1 + i % 2);
        children.insert();
        for (ItemType child : List.of(ItemType.SCREEN_IO, ItemType.PROGRAM_IO, ItemType.TABLE_COLUMN, ItemType.ENTITY_ATTR)) {
            ids.put(child, jdbc.sql("select id from item where project_id = ? and item_type = ? order by id").param(p).param(child.name())
                    .query(Long.class).list());
        }
        links();
        int specs = Integer.parseInt(System.getenv().getOrDefault("SEED_PROCESS_SPECS", "0"));
        if (specs > 0) processSpecs(specs);
        owners();
    }

    /**
     * {@code n} 프로세스명세서, 20% 신규, each named by one BA 요구사항 and describing 2 to 4 프로그램; 70% with a document
     * that says something, the rest with an empty one. A random of its own keeps U1's sequence as it was.
     */
    private void processSpecs(int n) {
        Random r = new Random(43);
        var rows = new Rows();
        for (int i = 0; i < n; i++) rows.add(ItemType.PROCESS, null, code(ItemType.PROCESS, i), i, bizIds.get(i % 10), null, r.nextDouble() < 0.2 ? "NEW" : "CURRENT");
        rows.insert();
        List<Long> list = jdbc.sql("select id from item where project_id = ? and item_type = 'PROCESS' order by id").param(p).query(Long.class).list();
        ids.put(ItemType.PROCESS, list);
        List<Long> bas = ids.get(ItemType.BA_REQ);
        List<Long> programs = ids.get(ItemType.PROGRAM);
        var l = new LinkRows();
        for (long spec : list) {
            l.add("REQ_ITEM", bas.get(r.nextInt(bas.size())), spec);
            for (int j = 2 + r.nextInt(3); j > 0; j--) l.add("DESCRIBES", spec, programs.get(r.nextInt(programs.size())));
        }
        l.insert();
        List<String> texts = new ArrayList<>();
        for (int i = 0; i < n; i++) texts.add(r.nextDouble() < 0.7 ? "주문을 받아 계좌별 잔고와 증거금을 확인하고 결과를 저장한다. " + i : "");
        jdbc.sql("insert into doc (item_id, text, search_text) select t.id, t.text, lower(t.text) from unnest(?::bigint[], ?::text[]) t(id, text)")
                .param(list.toArray(Long[]::new)).param(texts.toArray(String[]::new)).update();
    }

    private void addChildren(Rows rows, Map<Long, String[]> parents, ItemType parentType, ItemType type, IntUnaryOperator per) {
        List<Long> list = ids.get(parentType);
        for (int i = 0; i < list.size(); i++) {
            String[] f = parents.get(list.get(i));
            for (int c = 0; c < per.applyAsInt(i); c++) {
                String origin = "NEW".equals(f[1]) || rnd.nextDouble() < 0.1 ? "NEW" : "CURRENT";
                rows.add(type, list.get(i), "C" + c, rows.size(), Long.valueOf(f[0]), null, origin);
            }
        }
    }

    private Long system() {
        return rnd.nextDouble() < 0.8 ? systemIds.get(rnd.nextInt(systemIds.size())) : null;
    }

    private static String code(ItemType type, int i) {
        return type.autoPrefix().replace("TMP-", "") + String.format("%05d", i);
    }

    /** Rows for one multi-row insert. */
    private final class Rows {
        final List<String> types = new ArrayList<>();
        final List<Long> parents = new ArrayList<>();
        final List<String> codes = new ArrayList<>();
        final List<String> names = new ArrayList<>();
        final List<String> statuses = new ArrayList<>();
        final List<Long> bizs = new ArrayList<>();
        final List<Long> systems = new ArrayList<>();
        final List<String> origins = new ArrayList<>();
        final List<String> keys = new ArrayList<>();
        final List<String> fields = new ArrayList<>();

        int size() {
            return types.size();
        }

        void add(ItemType type, Long parent, String code, int i, Long biz, Long system, String origin) {
            types.add(type.name());
            parents.add(parent);
            codes.add(code);
            names.add(type.label() + " " + (i % 7 == 0 ? "증거금 일일 정산 내역 조회 " : "계좌별 거래 ") + i);
            statuses.add(type.defaultStatuses().isEmpty() ? "" : type.defaultStatuses().get(0));
            bizs.add(biz);
            systems.add(system);
            origins.add(origin);
            keys.add("c" + DIGITS.charAt(i / (62 * 62) % 62) + DIGITS.charAt(i / 62 % 62) + DIGITS.charAt(i % 62));
            Map<String, Object> f = new LinkedHashMap<>();
            List<String> required = REQUIRED.getOrDefault(type, List.of());
            boolean gap = !required.isEmpty() && rnd.nextDouble() < 0.3;
            for (int k = 0; k < required.size(); k++) {
                if (gap && k == required.size() - 1) continue;
                f.put(required.get(k), required.get(k).equals("io") ? "입력" : "업무 규칙에 따라 계좌별 잔고와 증거금을 계산하고 결과를 저장한다. " + i);
            }
            fields.add(json.writeValueAsString(f));
        }

        void insert() {
            jdbc.sql("""
                    insert into item (project_id, item_type, parent_id, code, name, status, biz_id, system_id, origin, sort_key, fields,
                      created_by, updated_by)
                    select ?, t.type, t.parent, t.code, t.name, t.status, t.biz, t.sys, t.origin, t.key, t.fields::jsonb, ?, ?
                    from unnest(?::text[], ?::bigint[], ?::text[], ?::text[], ?::text[], ?::bigint[], ?::bigint[], ?::text[], ?::text[], ?::text[])
                      as t(type, parent, code, name, status, biz, sys, origin, key, fields)""")
                    .param(p).param(admin.id()).param(admin.id()).param(types.toArray(String[]::new)).param(parents.toArray(Long[]::new))
                    .param(codes.toArray(String[]::new)).param(names.toArray(String[]::new)).param(statuses.toArray(String[]::new))
                    .param(bizs.toArray(Long[]::new)).param(systems.toArray(Long[]::new)).param(origins.toArray(String[]::new))
                    .param(keys.toArray(String[]::new)).param(fields.toArray(String[]::new)).update();
        }
    }

    private long pick(ItemType type) {
        List<Long> l = ids.get(type);
        return l.get(rnd.nextInt(l.size()));
    }

    /**
     * About 150,000 links. 900 현업 요구사항 under an RFP 요구사항; 950 BA 요구사항 refine one (50 of the 현업 two, 100 none, 50 BA
     * none); a BA 요구사항 names about 9 산출물 (30 none). Every 화면 uses 3 프로그램; every 프로그램 calls 2 of 200 common
     * 프로그램 and now and then another; a 프로그램 uses 10 테이블 and each of 5 hub 테이블 is used by 2,000 to 6,000
     * 프로그램. 단위테스트 test 1 or 2 산출물; entities map to tables; ERD relations on both.
     */
    private void links() {
        var l = new LinkRows();
        List<Long> goals = ids.get(ItemType.GOAL);
        List<Long> bizs = ids.get(ItemType.BIZ_REQ);
        List<Long> bas = ids.get(ItemType.BA_REQ);
        for (int k = 0; k < 900; k++) l.add("GOAL_REQ", goals.get(k % goals.size()), bizs.get(k));
        for (int k = 0; k < 900; k++) l.add("REFINES", bizs.get(k), bas.get(k));
        for (int k = 0; k < 50; k++) l.add("REFINES", bizs.get(k), bas.get(900 + k));
        for (int k = 0; k < bas.size(); k++) {
            if (k % 33 == 0) continue;
            long ba = bas.get(k);
            for (int j = 0; j < 2; j++) l.add("REQ_ITEM", ba, pick(ItemType.SCREEN));
            for (int j = 0; j < 4; j++) l.add("REQ_ITEM", ba, pick(ItemType.PROGRAM));
            l.add("REQ_ITEM", ba, pick(ItemType.TABLE));
            l.add("REQ_ITEM", ba, pick(ItemType.TABLE_COLUMN));
            if (rnd.nextDouble() < 0.5) l.add("REQ_ITEM", ba, pick(ItemType.INTERFACE));
            if (rnd.nextDouble() < 0.3) l.add("REQ_ITEM", ba, pick(ItemType.ENTITY));
            if (rnd.nextDouble() < 0.3) l.add("REQ_ITEM", ba, pick(ItemType.UNIT_TEST));
        }
        List<Long> programs = ids.get(ItemType.PROGRAM);
        for (long screen : ids.get(ItemType.SCREEN)) for (int j = 0; j < 3; j++) l.add("USES", screen, pick(ItemType.PROGRAM));
        for (int k = COMMON_PROGRAMS; k < programs.size(); k++) {
            for (int j = 0; j < 2; j++) l.add("USES", programs.get(k), programs.get(rnd.nextInt(COMMON_PROGRAMS)));
            if (rnd.nextDouble() < 0.2) l.add("USES", programs.get(k), pick(ItemType.PROGRAM));
        }
        List<Long> tables = ids.get(ItemType.TABLE);
        for (long program : programs) for (int j = 0; j < 10; j++) l.add("USES", program, tables.get(HUB_USERS.length + rnd.nextInt(tables.size() - HUB_USERS.length)));
        for (int h = 0; h < HUB_USERS.length; h++) {
            for (int k = 0; k < HUB_USERS[h]; k++) l.add("USES", programs.get(rnd.nextInt(programs.size())), tables.get(h));
        }
        for (long program : programs) if (rnd.nextDouble() < 0.25) l.add("USES", program, pick(ItemType.INTERFACE));
        for (long ut : ids.get(ItemType.UNIT_TEST)) {
            l.add("TESTS", rnd.nextDouble() < 0.7 ? pick(ItemType.PROGRAM) : pick(ItemType.SCREEN), ut);
            if (rnd.nextDouble() < 0.5) l.add("TESTS", pick(ItemType.PROGRAM), ut);
        }
        List<Long> entities = ids.get(ItemType.ENTITY);
        for (int k = 0; k < entities.size(); k++) l.add("MAPS", entities.get(k), tables.get(k % tables.size()));
        for (int k = 0; k < 3_000; k++) l.add("ERD_REL", pick(ItemType.TABLE), pick(ItemType.TABLE));
        for (int k = 0; k < 1_000; k++) l.add("ERD_REL", pick(ItemType.ENTITY), pick(ItemType.ENTITY));
        l.insert();
    }

    private final class LinkRows {
        final Set<String> seen = new HashSet<>();
        final List<String> types = new ArrayList<>();
        final List<Long> froms = new ArrayList<>();
        final List<Long> tos = new ArrayList<>();

        void add(String type, long from, long to) {
            if (from == to || !seen.add(type + ":" + from + ":" + to)) return;
            types.add(type);
            froms.add(from);
            tos.add(to);
        }

        void insert() {
            jdbc.sql("""
                    insert into link (project_id, link_type, from_id, to_id, created_by)
                    select ?, t.type, t.f, t.t, ? from unnest(?::text[], ?::bigint[], ?::bigint[]) as t(type, f, t)""")
                    .param(p).param(admin.id()).param(types.toArray(String[]::new)).param(froms.toArray(Long[]::new)).param(tos.toArray(Long[]::new))
                    .update();
        }
    }

    /**
     * {@value #OWNERS_PER_BIZ} people per 업무 (250 of the 400 to 500 users: the 설계, 개발 and BA staff; a guess at the real
     * split). The owner of a top-level item is one of its 업무's people by a hash of its id, so each owns about 200 items
     * of every kind; a child's is its parent's. Written after the links, so the random sequence of U1's seed is unchanged.
     */
    private void owners() {
        List<Long> biz = new ArrayList<>();
        List<Integer> slots = new ArrayList<>();
        List<String> logins = new ArrayList<>();
        for (long b : bizIds) {
            for (int k = 0; k < OWNERS_PER_BIZ; k++) {
                biz.add(b);
                slots.add(k);
                logins.add("seed" + p + "b" + b + "o" + k);
            }
        }
        jdbc.sql("""
                insert into app_user (login, display_name, password_hash, role, must_change_password)
                select t.login, '담당 ' || t.login, '-', 'DEV', false from unnest(?::text[]) t(login)""")
                .param(logins.toArray(String[]::new)).update();
        jdbc.sql("""
                update item i set owner_ids = array[u.id]
                from unnest(?::bigint[], ?::int[], ?::text[]) o(biz_id, slot, login) join app_user u on u.login = o.login
                where i.project_id = ? and i.parent_id is null and i.biz_id = o.biz_id and o.slot = abs(hashtext(i.id::text)) % ?""")
                .param(biz.toArray(Long[]::new)).param(slots.toArray(Integer[]::new)).param(logins.toArray(String[]::new)).param(p)
                .param(OWNERS_PER_BIZ).update();
        jdbc.sql("update item c set owner_ids = pi.owner_ids from item pi where c.project_id = ? and c.parent_id = pi.id")
                .param(p).update();
    }

    /** Removes the project's notifications, flags, links, items and their history, and the seed's people with their audit rows. */
    public void delete() {
        jdbc.sql("delete from notification where project_id = ?").param(p).update();
        jdbc.sql("delete from impact_flag where project_id = ?").param(p).update();
        jdbc.sql("delete from link where project_id = ?").param(p).update();
        jdbc.sql("delete from item_history h using item i where h.item_id = i.id and i.project_id = ?").param(p).update();
        jdbc.sql("delete from doc d using item i where d.item_id = i.id and i.project_id = ?").param(p).update();
        jdbc.sql("delete from item where project_id = ? and parent_id is not null").param(p).update();
        jdbc.sql("delete from item where project_id = ?").param(p).update();
        jdbc.sql("delete from audit_log a using app_user u where a.user_id = u.id and u.login like ?").param("seed" + p + "b%").update();
        jdbc.sql("delete from app_user where login like ?").param("seed" + p + "b%").update();
    }
}
