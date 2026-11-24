package req.excel;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import java.util.zip.ZipOutputStream;
import org.dhatim.fastexcel.Workbook;
import org.dhatim.fastexcel.Worksheet;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.item.Batch;
import req.item.BatchResult;
import req.item.ItemDto;
import req.item.ItemService;
import req.item.NewItem;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;

/**
 * A fresh project per test, xlsx files written with the fastexcel writer (synthetic data only), and helpers around
 * {@link ImportService}.
 */
abstract class ImportFixture extends IntegrationTest {

    @Autowired ImportService imports;
    @Autowired ImportSession sessions;
    @Autowired ItemService items;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;

    long project;
    UserPrincipal admin;

    void setUpProject() {
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        project = projects.createProject("I" + UUID.randomUUID().toString().substring(0, 8), "가져오기", null);
    }

    // ---- workbooks

    /** A formula cell with the value Excel cached for it ({@code cached} a String or a Number). */
    record Formula(String formula, Object cached) {}

    static List<Object> row(Object... cells) {
        return Arrays.asList(cells);
    }

    @SafeVarargs
    static Map<String, List<List<Object>>> sheet(String name, List<Object>... rows) {
        var m = new LinkedHashMap<String, List<List<Object>>>();
        m.put(name, List.of(rows));
        return m;
    }

    @SafeVarargs
    static byte[] xlsx(List<Object>... rows) {
        return xlsx(sheet("Sheet1", rows));
    }

    /** One workbook; sheets in map order. Null cells stay empty; dates get a yyyy-mm-dd format. */
    static byte[] xlsx(Map<String, List<List<Object>>> sheets) {
        var out = new ByteArrayOutputStream();
        Map<String, String> cached = new LinkedHashMap<>(); // "<sheet no>|<ref>" -> the <v> to add, with t="str" for text
        try {
            Workbook wb = new Workbook(out, "req-test", "1.0");
            int n = 0;
            for (var e : sheets.entrySet()) {
                n++;
                Worksheet ws = wb.newWorksheet(e.getKey());
                List<List<Object>> rows = e.getValue();
                for (int r = 0; r < rows.size(); r++) {
                    List<Object> cells = rows.get(r);
                    for (int c = 0; c < cells.size(); c++) {
                        Object v = cells.get(c);
                        if (v == null) continue;
                        switch (v) {
                            case String s -> ws.value(r, c, s);
                            case Number num -> ws.value(r, c, num);
                            case Boolean b -> ws.value(r, c, b);
                            case LocalDate d -> {
                                ws.value(r, c, d);
                                ws.style(r, c).format("yyyy-mm-dd").set();
                            }
                            case Formula f -> {
                                ws.formula(r, c, f.formula());
                                cached.put(n + "|" + ref(r, c), (f.cached() instanceof String ? "S" : "N") + f.cached());
                            }
                            default -> throw new IllegalArgumentException("cell " + v);
                        }
                    }
                }
            }
            wb.finish();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
        return cached.isEmpty() ? out.toByteArray() : withCachedValues(out.toByteArray(), cached);
    }

    static String ref(int row, int col) {
        return org.dhatim.fastexcel.reader.CellAddress.convertNumToColString(col) + (row + 1);
    }

    /** The fastexcel writer leaves formulas without a cached value; Excel always writes one. This adds it. */
    private static byte[] withCachedValues(byte[] xlsx, Map<String, String> cached) {
        try {
            Path f = Files.createTempFile("import-fixture", ".xlsx");
            try {
                Files.write(f, xlsx);
                var out = new ByteArrayOutputStream();
                try (var zip = new ZipFile(f.toFile()); var zout = new ZipOutputStream(out)) {
                    for (var en = zip.entries(); en.hasMoreElements();) {
                        ZipEntry e = en.nextElement();
                        byte[] b = zip.getInputStream(e).readAllBytes();
                        var m = java.util.regex.Pattern.compile("xl/worksheets/sheet(\\d+)\\.xml").matcher(e.getName());
                        if (m.matches()) {
                            String s = new String(b, StandardCharsets.UTF_8);
                            for (var c : cached.entrySet()) {
                                String[] key = c.getKey().split("\\|");
                                if (!key[0].equals(m.group(1))) continue;
                                boolean text = c.getValue().startsWith("S");
                                String v = c.getValue().substring(1);
                                s = s.replaceFirst("<c r=\"" + key[1] + "\"([^>]*)><f>(.*?)</f></c>",
                                        "<c r=\"" + key[1] + "\"$1" + (text ? " t=\"str\"" : "") + "><f>$2</f><v>" + v + "</v></c>");
                            }
                            b = s.getBytes(StandardCharsets.UTF_8);
                        }
                        zout.putNextEntry(new ZipEntry(e.getName()));
                        zout.write(b);
                        zout.closeEntry();
                    }
                }
                return out.toByteArray();
            } finally {
                Files.deleteIfExists(f);
            }
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    static MockMultipartFile file(byte[] xlsx) {
        return new MockMultipartFile("file", "목록.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", xlsx);
    }

    // ---- requests

    static ColumnMap map(int col, String target) {
        return new ColumnMap(col, target);
    }

    /** Sheet 1, header row 1, data from row 2, match on code, create the missing ones. */
    static ImportRequest req(ItemType type, ColumnMap... mapping) {
        return new ImportRequest(0, 1, 2, type, List.of(mapping), true, true, Map.of(), null, null);
    }

    static ImportRequest withDefaults(ImportRequest r, Map<String, Object> defaults) {
        return new ImportRequest(r.sheet(), r.headerRow(), r.dataStartRow(), r.type(), r.mapping(), r.matchOnCode(), r.createMissing(),
                defaults, r.skipIfContains(), r.preset());
    }

    UUID upload(UserPrincipal u, ItemType type, byte[] xlsx) {
        return imports.upload(u, project, type, file(xlsx)).importId();
    }

    // ---- data

    long create(ItemType type, Long parent, Map<String, Object> values) {
        BatchResult r = items.apply(admin, project, new Batch(List.of(new NewItem(type, parent, null, values)), List.of(), List.of(), List.of(),
                List.of()));
        if (!r.rejected().isEmpty()) throw new IllegalStateException(r.rejected().toString());
        return r.createdIds().get(0);
    }

    long create(ItemType type, Map<String, Object> values) {
        return create(type, null, values);
    }

    List<ItemDto> list(ItemType type) {
        return items.list(project, type, null);
    }

    ItemDto byCode(ItemType type, String code) {
        return list(type).stream().filter(i -> i.code().equals(code)).findFirst().orElse(null);
    }

    long itemCount() {
        return jdbc.sql("select count(*) from item where project_id = ?").param(project).query(Long.class).single();
    }

    long historyCount() {
        return jdbc.sql("select count(*) from item_history h join item i on i.id = h.item_id where i.project_id = ?").param(project)
                .query(Long.class).single();
    }

    /** The 업무 with the code in this test's project, created when missing. */
    long biz(String code) {
        return projects.biz(project).stream().filter(b -> b.code().equals(code)).findFirst()
                .map(b -> b.id()).orElseGet(() -> projects.createBiz(project, code, code).id());
    }

    /** A new user with the role, assigned to these 업무 of this test's project. */
    UserPrincipal member(Role role, String... bizCodes) {
        String login = uniqueLogin();
        createUser(login, role);
        long id = jdbc.sql("select id from app_user where login = ?").param(login).query(Long.class).single();
        Set<Long> ids = new HashSet<>();
        for (String c : bizCodes) ids.add(biz(c));
        if (!ids.isEmpty()) projects.assignBiz(id, ids);
        directory.invalidate(id);
        return directory.principal(id);
    }

    static List<String> actions(ImportPreview p) {
        return p.rows().stream().map(ImportPreview.Row::action).toList();
    }

    static ImportPreview.Row rowAt(ImportPreview p, int rowNum) {
        return p.rows().stream().filter(r -> r.rowNum() == rowNum).findFirst()
                .orElseThrow(() -> new AssertionError("no preview row " + rowNum + " in " + p.rows()));
    }

    static <T> List<T> concat(List<T> a, List<T> b) {
        var out = new ArrayList<T>(a);
        out.addAll(b);
        return out;
    }
}
