package req.auth;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.List;
import org.dhatim.fastexcel.Workbook;
import org.dhatim.fastexcel.Worksheet;
import org.dhatim.fastexcel.reader.ReadableWorkbook;
import org.dhatim.fastexcel.reader.Row;
import org.junit.jupiter.api.Test;
import req.support.IntegrationTest;

class UserImportTest extends IntegrationTest {

    private byte[] xlsx(String[]... rows) throws Exception {
        var out = new ByteArrayOutputStream();
        try (var wb = new Workbook(out, "test", "1.0")) {
            Worksheet ws = wb.newWorksheet("사용자");
            String[] header = {"아이디", "이름", "부서", "역할"};
            for (int c = 0; c < header.length; c++) ws.value(0, c, header[c]);
            for (int r = 0; r < rows.length; r++) {
                for (int c = 0; c < rows[r].length; c++) {
                    if (!rows[r][c].isEmpty()) ws.value(r + 1, c, rows[r][c]);
                }
            }
        }
        return out.toByteArray();
    }

    private List<List<String>> read(byte[] data) throws Exception {
        var result = new ArrayList<List<String>>();
        try (var wb = new ReadableWorkbook(new ByteArrayInputStream(data)); var rows = wb.getFirstSheet().openStream()) {
            for (Row row : (Iterable<Row>) rows::iterator) {
                var cells = new ArrayList<String>();
                for (int c = 0; c < 4; c++) cells.add(row.getCellAsString(c).orElse(""));
                result.add(cells);
            }
        }
        return result;
    }

    @Test
    void importCreatesUsersAndReportsDuplicates() throws Exception {
        String login = "ba9" + uniqueLogin();
        var res = admin().upload("/api/admin/users/import", "file", "users.xlsx",
                xlsx(new String[] {login, "김민준", "증거금운영팀", "BA"}, new String[] {"admin", "중복", "", "관리자"},
                        new String[] {login + "x", "이서연", "", "설계/개발"}, new String[] {login + "y", "오류", "", "없는역할"}));
        assertThat(res.status()).isEqualTo(200);
        var rows = read(res.body());
        assertThat(rows.get(0)).containsExactly("아이디", "이름", "임시 비밀번호", "결과");
        assertThat(rows.get(1).get(0)).isEqualTo(login);
        assertThat(rows.get(1).get(3)).isEqualTo("생성");
        assertThat(rows.get(1).get(2)).hasSize(12);
        assertThat(rows.get(2).get(3)).isEqualTo("이미 있음");
        assertThat(rows.get(3).get(3)).isEqualTo("생성");
        assertThat(rows.get(4).get(3)).startsWith("역할 오류");
        var role = jdbc.sql("select role from app_user where login = ?").param(login + "x").query(String.class).single();
        assertThat(role).isEqualTo("DEV");
        // the temporary password works and forces a change
        var l = anon().post("/api/auth/login", java.util.Map.of("login", login, "password", rows.get(1).get(2)));
        assertThat(l.status()).isEqualTo(200);
        assertThat(l.json().path("user").path("mustChangePassword").asBoolean()).isTrue();
    }

    @Test
    void numericLoginCellsAreImportedAsText() throws Exception {
        long n = 20_000_000L + (System.nanoTime() % 9_000_000L + 9_000_000L) % 9_000_000L; // unique 사번-like number
        var out = new ByteArrayOutputStream();
        try (var wb = new Workbook(out, "test", "1.0")) {
            Worksheet ws = wb.newWorksheet("사용자");
            String[] header = {"아이디", "이름", "부서", "역할"};
            for (int c = 0; c < header.length; c++) ws.value(0, c, header[c]);
            ws.value(1, 0, n);
            ws.value(1, 1, "사번사용자");
            ws.value(1, 3, "BA");
        }
        var res = admin().upload("/api/admin/users/import", "file", "users.xlsx", out.toByteArray());
        assertThat(res.status()).isEqualTo(200);
        var rows = read(res.body());
        assertThat(rows.get(1).get(0)).isEqualTo(String.valueOf(n));
        assertThat(rows.get(1).get(3)).isEqualTo("생성");
        assertThat(jdbc.sql("select count(*) from app_user where login = ?").param(String.valueOf(n)).query(Long.class).single())
                .isEqualTo(1L);
    }

    @Test
    void importRequiresAdmin() throws Exception {
        assertThat(user(Role.BA).upload("/api/admin/users/import", "file", "u.xlsx", xlsx()).status()).isEqualTo(403);
    }
}
