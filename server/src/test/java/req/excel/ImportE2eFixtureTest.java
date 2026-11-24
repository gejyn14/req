package req.excel;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import org.dhatim.fastexcel.reader.Cell;
import org.dhatim.fastexcel.reader.ReadableWorkbook;
import org.dhatim.fastexcel.reader.Row;
import org.junit.jupiter.api.Test;

/**
 * The xlsx that web/e2e/import.spec.ts uploads: a small synthetic sheet shaped like the WINGS 전체화면목록 (team, screen
 * number, job number, screen name), one 예시 row and three real rows. The e2e tests cannot write an xlsx without a new npm
 * package, so the file is checked in and this test keeps it equal to {@link #ROWS}. To regenerate after a change:
 * {@code IMPORT_FIXTURE_WRITE=1 ./gradlew :server:test --tests req.excel.ImportE2eFixtureTest}.
 */
class ImportE2eFixtureTest {

    static final Path FILE = Path.of("../web/e2e/fixtures/wings-screen-list.xlsx");

    static final List<List<Object>> ROWS = List.of(
            List.of("팀명", "화면번호", "업무번호", "화면명"),
            List.of("예시팀", "IM9999 예시", "0000", "예시 화면"),
            List.of("가져오기팀", "IM0110", "0101", "가져오기 화면 하나"),
            List.of("가져오기팀", "IM0120", "0102", "가져오기 화면 둘"),
            List.of("가져오기팀", "IM0130", "0103", "가져오기 화면 셋"));

    @Test
    void theCheckedInFileHoldsTheseRows() throws IOException {
        if ("1".equals(System.getenv("IMPORT_FIXTURE_WRITE"))) {
            Files.createDirectories(FILE.getParent());
            Files.write(FILE, ImportFixture.xlsx(ImportFixture.sheet("화면목록", ROWS.toArray(List[]::new))));
        }
        assertThat(FILE).as("run with IMPORT_FIXTURE_WRITE=1 to create it").exists();
        assertThat(read(FILE)).isEqualTo(ROWS.stream().map(r -> r.stream().map(String::valueOf).toList()).toList());
    }

    private static List<List<String>> read(Path file) throws IOException {
        try (InputStream in = Files.newInputStream(file); var wb = new ReadableWorkbook(in)) {
            assertThat(wb.getFirstSheet().getName()).isEqualTo("화면목록");
            var rows = new ArrayList<List<String>>();
            for (Row r : wb.getFirstSheet().read()) {
                var cells = new ArrayList<String>();
                for (Cell c : r) cells.add(c == null ? "" : c.getText());
                rows.add(cells);
            }
            return rows;
        }
    }
}
