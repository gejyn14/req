package req.auth;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.dhatim.fastexcel.Workbook;
import org.dhatim.fastexcel.Worksheet;
import org.dhatim.fastexcel.reader.Cell;
import org.dhatim.fastexcel.reader.CellType;
import org.dhatim.fastexcel.reader.ReadableWorkbook;
import org.dhatim.fastexcel.reader.Row;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import req.common.ApiException;

/** Creates accounts from an xlsx (아이디, 이름, 부서, 역할) and reports the temporary passwords in another xlsx. */
@Service
public class UserImportService {

    private static final int MAX_ROWS = 2000;

    private record Line(String login, String name, String department, String role) {}

    private record Outcome(String login, String name, String temp, String result) {}

    private final UserRepository users;
    private final PasswordEncoder encoder;
    private final AuditLog audit;

    public UserImportService(UserRepository users, PasswordEncoder encoder, AuditLog audit) {
        this.users = users;
        this.encoder = encoder;
        this.audit = audit;
    }

    /** A row of a staff role is refused, with its reason, unless the actor holds {@link Capability#STAFF_ACCOUNTS}. */
    public byte[] importUsers(UserPrincipal actor, InputStream xlsx, String ip) {
        actor.require(Capability.REGISTER_TEAM);
        List<Line> lines = read(xlsx);
        if (lines.size() > MAX_ROWS) {
            throw new ApiException(HttpStatus.PAYLOAD_TOO_LARGE, "BATCH_TOO_LARGE", "한 번에 " + MAX_ROWS + "명까지 가져올 수 있습니다.");
        }
        Set<String> taken = new HashSet<>(users.existingLogins(new HashSet<>(lines.stream().map(l -> l.login).toList())));
        // Decide each row first, so that the slow password hashing can run in parallel for the rows that will be created.
        var plan = new ArrayList<Outcome>();
        var toCreate = new ArrayList<Integer>();
        for (Line l : lines) {
            Role role = Role.parse(l.role);
            if (l.login.isEmpty()) {
                plan.add(new Outcome(l.login, l.name, "", "아이디 없음"));
            } else if (taken.contains(l.login)) {
                plan.add(new Outcome(l.login, l.name, "", "이미 있음"));
            } else if (role == null) {
                plan.add(new Outcome(l.login, l.name, "", "역할 오류: " + l.role));
            } else if (role.staff() && !actor.role().can(Capability.STAFF_ACCOUNTS)) {
                plan.add(new Outcome(l.login, l.name, "", "관리자만 만드는 역할: " + role.label()));
            } else {
                taken.add(l.login);
                toCreate.add(plan.size());
                plan.add(new Outcome(l.login, l.name, TempPasswords.generate(), "생성"));
            }
        }
        List<String> hashes = toCreate.parallelStream().map(i -> encoder.encode(plan.get(i).temp)).toList();
        int created = 0;
        for (int k = 0; k < toCreate.size(); k++) {
            int i = toCreate.get(k);
            Line l = lines.get(i);
            Outcome o = plan.get(i);
            try {
                users.insert(l.login, l.name.isEmpty() ? l.login : l.name, l.department, hashes.get(k), Role.parse(l.role), true);
                created++;
            } catch (DuplicateKeyException e) {
                plan.set(i, new Outcome(l.login, l.name, "", "이미 있음"));
            }
        }
        audit.record(actor.id(), actor.login(), "USER_IMPORT", Map.of("rows", lines.size(), "created", created), ip);
        return write(plan);
    }

    private List<Line> read(InputStream in) {
        var lines = new ArrayList<Line>();
        try (var wb = new ReadableWorkbook(in); var rows = wb.getFirstSheet().openStream()) {
            List<Row> all = rows.toList();
            if (all.isEmpty()) throw invalid("빈 파일입니다.");
            Row header = all.get(0);
            int cLogin = column(header, "아이디"), cName = column(header, "이름");
            int cDept = column(header, "부서"), cRole = column(header, "역할");
            if (cLogin < 0 || cName < 0 || cRole < 0) throw invalid("첫 행에 아이디, 이름, 역할 열이 있어야 합니다.");
            for (Row r : all.subList(1, all.size())) {
                Line l = new Line(cell(r, cLogin), cell(r, cName), cDept < 0 ? "" : cell(r, cDept), cell(r, cRole));
                if (l.login.isEmpty() && l.name.isEmpty() && l.department.isEmpty() && l.role.isEmpty()) continue;
                lines.add(l);
            }
        } catch (IOException | RuntimeException e) {
            if (e instanceof ApiException ae) throw ae;
            throw invalid("엑셀(xlsx) 파일을 읽을 수 없습니다.");
        }
        return lines;
    }

    private static ApiException invalid(String message) {
        return new ApiException(HttpStatus.BAD_REQUEST, "INVALID_FILE", message);
    }

    private static int column(Row header, String title) {
        for (int c = 0; c < header.getCellCount(); c++) {
            if (title.equals(cell(header, c))) return c;
        }
        return -1;
    }

    private static String cell(Row row, int c) {
        if (c >= row.getCellCount()) return "";
        return row.getOptionalCell(c).map(UserImportService::text).orElse("");
    }

    /** Text of any cell type; numbers (e.g. a 사번 typed as a number) lose a trailing ".0". */
    private static String text(Cell cell) {
        if (cell.getType() == CellType.NUMBER) {
            return ((BigDecimal) cell.getValue()).stripTrailingZeros().toPlainString();
        }
        String t = cell.getText();
        return t == null ? "" : t.trim();
    }

    private byte[] write(List<Outcome> outcomes) {
        var out = new ByteArrayOutputStream();
        try (var wb = new Workbook(out, "req", "1.0")) {
            Worksheet ws = wb.newWorksheet("결과");
            String[] header = {"아이디", "이름", "임시 비밀번호", "결과"};
            for (int c = 0; c < header.length; c++) ws.value(0, c, header[c]);
            for (int i = 0; i < outcomes.size(); i++) {
                Outcome o = outcomes.get(i);
                ws.value(i + 1, 0, o.login);
                ws.value(i + 1, 1, o.name);
                if (!o.temp.isEmpty()) ws.value(i + 1, 2, o.temp);
                ws.value(i + 1, 3, o.result);
            }
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
        return out.toByteArray();
    }
}
