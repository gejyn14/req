package req.excel;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;
import org.springframework.http.HttpStatus;
import req.common.ApiException;
import req.meta.ItemType;

/**
 * The WINGS 화면조사 formats (spec §6.4, §6.12), the first import presets. Their 판정 columns are never mapped.
 *
 * <ul>
 *   <li>{@link #WINGS_SCREEN_LIST} (전체화면목록): the header is the row of the first five that names the most of its
 *       columns (row 1 when none does), the data from the row after it; columns found by header text (화면ID or 화면번호
 *       or 화면아이디 = code, 화면명 = name, 업무번호 = 업무번호); new screens added as 현행; 예시 rows skipped.
 *   <li>{@link #WINGS_SCREEN_INFO} (화면설명): every sheet; I = 화면ID, M = 화면 내용, N = 주요기능, O–U = the 기능 구분
 *       marks 조회 등록 수정 삭제 관리 출력 기타. Only screens already in the list are updated: a data row is any row whose
 *       column I is a screen's code once spaces are taken out and letters upper-cased.
 * </ul>
 */
final class ImportPresets {

    static final String WINGS_SCREEN_LIST = "WINGS_SCREEN_LIST";
    static final String WINGS_SCREEN_INFO = "WINGS_SCREEN_INFO";
    static final Set<String> NAMES = Set.of(WINGS_SCREEN_LIST, WINGS_SCREEN_INFO);

    private static final Set<String> CODE_HEADERS = keys("화면ID", "화면id", "화면번호", "화면아이디");
    private static final String NAME_HEADER = CellText.headerKey("화면명");
    private static final String JOB_NO_HEADER = CellText.headerKey("업무번호");

    /** The 기능 구분 choices, in the order of columns O to U. */
    static final List<String> FUNCTIONS = List.of("조회", "등록", "수정", "삭제", "관리", "출력", "기타");
    private static final int COL_I = 8;
    private static final int COL_M = 12;
    private static final int COL_N = 13;
    private static final int COL_O = 14;

    private ImportPresets() {}

    /** The preset's request for an upload whose chosen sheet starts with {@code rows} (row 1 first). */
    static ImportRequest request(String preset, int sheet, List<Object[]> rows) {
        if (WINGS_SCREEN_LIST.equals(preset)) return screenList(sheet, rows);
        if (WINGS_SCREEN_INFO.equals(preset)) return screenInfo();
        throw new ApiException(HttpStatus.BAD_REQUEST, "UNKNOWN_PRESET", "알 수 없는 가져오기 형식입니다: " + preset);
    }

    static ImportRequest screenList(int sheet, List<Object[]> rows) {
        int headerRow = 1;
        List<ColumnMap> mapping = rows.isEmpty() ? List.of() : screenListColumns(rows.getFirst());
        for (int at = 2; at <= rows.size(); at++) {
            List<ColumnMap> found = screenListColumns(rows.get(at - 1));
            if (found.size() > mapping.size()) {
                headerRow = at;
                mapping = found;
            }
        }
        return new ImportRequest(sheet, headerRow, headerRow + 1, ItemType.SCREEN, mapping, true, true, Map.of("origin", "CURRENT"), "예시",
                WINGS_SCREEN_LIST);
    }

    private static List<ColumnMap> screenListColumns(Object[] header) {
        List<ColumnMap> mapping = new ArrayList<>();
        boolean code = false;
        boolean name = false;
        boolean jobNo = false;
        for (int c = 0; c < header.length; c++) {
            String key = CellText.headerKey(CellText.text(header[c]));
            if (!code && CODE_HEADERS.contains(key)) {
                mapping.add(new ColumnMap(c, "code"));
                code = true;
            } else if (!name && NAME_HEADER.equals(key)) {
                mapping.add(new ColumnMap(c, "name"));
                name = true;
            } else if (!jobNo && JOB_NO_HEADER.equals(key)) {
                mapping.add(new ColumnMap(c, "fields.job_no"));
                jobNo = true;
            }
        }
        return mapping;
    }

    static ImportRequest screenInfo() {
        List<ColumnMap> mapping = new ArrayList<>(List.of(new ColumnMap(COL_I, "code"), new ColumnMap(COL_M, "fields.content"),
                new ColumnMap(COL_N, "fields.main_function")));
        for (int i = 0; i < FUNCTIONS.size(); i++) mapping.add(new ColumnMap(COL_O + i, "fields.functions=" + FUNCTIONS.get(i)));
        return new ImportRequest(-1, 0, 1, ItemType.SCREEN, mapping, true, false, Map.of(), null, WINGS_SCREEN_INFO);
    }

    /** What a code is matched by: as written (trimmed), or for 화면설명 without any space and upper-cased. */
    static String matchKey(String preset, String code) {
        if (code == null) return null;
        if (!WINGS_SCREEN_INFO.equals(preset)) return code;
        return code.replaceAll("\\s+", "").toUpperCase(Locale.ROOT);
    }

    private static Set<String> keys(String... headers) {
        return java.util.Arrays.stream(headers).map(CellText::headerKey).collect(Collectors.toUnmodifiableSet());
    }
}
