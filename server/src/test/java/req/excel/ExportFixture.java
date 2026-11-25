package req.excel;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.dhatim.fastexcel.reader.Cell;
import org.dhatim.fastexcel.reader.ReadableWorkbook;
import org.dhatim.fastexcel.reader.Row;
import org.dhatim.fastexcel.reader.Sheet;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.item.Batch;
import req.item.ItemService;
import req.item.NewItem;
import req.meta.ItemType;
import req.meta.LinkType;
import req.project.ProjectService;
import req.support.IntegrationTest;

/** A fresh project named 신원장 with helpers to create items, links and to read an exported workbook back. */
abstract class ExportFixture extends IntegrationTest {

    @Autowired ItemService items;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired XlsxExporter exporter;

    long project;
    UserPrincipal admin;

    void setUpProject() {
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        project = projects.createProject("X" + UUID.randomUUID().toString().substring(0, 8), "신원장", null);
    }

    long item(ItemType type, Long parent, Map<String, Object> values) {
        var r = items.apply(admin, project, new Batch(List.of(new NewItem(type, parent, null, values)), List.of(), List.of(), List.of(), List.of()));
        if (!r.rejected().isEmpty()) throw new IllegalStateException(r.rejected().toString());
        return r.createdIds().get(0);
    }

    long item(ItemType type, Map<String, Object> values) {
        return item(type, null, values);
    }

    void link(LinkType t, long from, long to) {
        jdbc.sql("insert into link (project_id, link_type, from_id, to_id, attrs, created_by) values (?, ?, ?, ?, '{}'::jsonb, ?)")
                .param(project).param(t.name()).param(from).param(to).param(admin.id()).update();
    }

    void delete(long id) {
        items.apply(admin, project, new Batch(List.of(), List.of(), List.of(id), List.of(), List.of()));
    }

    byte[] export(ItemType type, List<Long> ids, String... columns) {
        return export(new ExportSpec(project, type, ids, List.of(columns), Map.of()));
    }

    byte[] export(ExportSpec spec) {
        var out = new ByteArrayOutputStream();
        try {
            exporter.write(out, spec, admin);
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
        return out.toByteArray();
    }

    /** The first sheet's rows, row 1 (the labels) first. */
    static List<List<Cell>> read(byte[] xlsx) {
        return read(xlsx, 0);
    }

    /** One sheet's rows, each as wide as the widest (a missing cell is null). */
    static List<List<Cell>> read(byte[] xlsx, int sheet) {
        try (var wb = new ReadableWorkbook(new ByteArrayInputStream(xlsx))) {
            List<Row> read = wb.getSheet(sheet).orElseThrow().read();
            int width = read.stream().mapToInt(Row::getCellCount).max().orElse(0);
            List<List<Cell>> rows = new ArrayList<>();
            for (Row r : read) {
                var cells = new ArrayList<Cell>();
                for (int c = 0; c < width; c++) cells.add(c < r.getCellCount() ? r.getCell(c) : null);
                rows.add(cells);
            }
            return rows;
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }

    static List<String> sheetNames(byte[] xlsx) {
        try (var wb = new ReadableWorkbook(new ByteArrayInputStream(xlsx))) {
            return wb.getSheets().map(Sheet::getName).toList();
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }

    static String sheetName(byte[] xlsx) {
        try (var wb = new ReadableWorkbook(new ByteArrayInputStream(xlsx))) {
            Sheet s = wb.getFirstSheet();
            return s.getName();
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }

    /** One part of the zip as text (e.g. {@code xl/worksheets/sheet1.xml}). */
    static String part(byte[] xlsx, String name) {
        try {
            java.nio.file.Path f = java.nio.file.Files.createTempFile("export", ".xlsx");
            java.nio.file.Files.write(f, xlsx);
            try (var zip = new java.util.zip.ZipFile(f.toFile())) {
                var e = zip.getEntry(name);
                if (e == null) throw new IllegalStateException("no part " + name);
                return new String(zip.getInputStream(e).readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
            } finally {
                java.nio.file.Files.deleteIfExists(f);
            }
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }

    static List<String> texts(List<Cell> row) {
        return row.stream().map(c -> c == null ? "" : c.getText()).toList();
    }
}
