package req.template;

import static req.meta.FieldType.*;

import java.util.ArrayList;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import req.meta.FieldType;
import req.meta.ItemType;

/** The project-wide fields every new project starts with, per item type. */
final class DefaultTemplates {

    private static final Map<ItemType, List<FieldDef>> FIELDS = new EnumMap<>(ItemType.class);

    static {
        put(ItemType.GOAL, f("description", "설명", LONG_TEXT, false));
        put(ItemType.BIZ_REQ, f("content", "요구 내용", RICH_TEXT, true), f("requester_dept", "요청 부서", TEXT, false),
                f("desired_date", "희망 일자", DATE, false));
        put(ItemType.BA_REQ, f("content", "요구사항", RICH_TEXT, true), f("acceptance", "완료 기준", LONG_TEXT, false),
                sel("priority", "우선순위", SELECT, false, "상", "중", "하"));
        // 요건명 and 담당 are the core name and owner cells.
        put(ItemType.IT_REQ, sel("category", "분류", SELECT, true, "기능", "비기능", "데이터 이관", "인터페이스", "보안", "성능", "기타"),
                f("content", "내용", RICH_TEXT, true), f("basis", "근거", TEXT, false), sel("priority", "우선순위", SELECT, false, "상", "중", "하"));
        put(ItemType.ENTITY, f("description", "설명", LONG_TEXT, true));
        put(ItemType.ENTITY_ATTR, f("description", "설명", TEXT, false), f("identifier", "식별자", BOOLEAN, false),
                f("domain", "도메인", TEXT, false));
        put(ItemType.SCREEN, sel("screen_type", "화면유형", SELECT, true, "조회", "등록", "처리", "출력", "팝업"),
                f("menu_path", "메뉴 경로", TEXT, false), f("job_no", "업무번호", TEXT, false), f("content", "화면 내용", LONG_TEXT, true),
                f("main_function", "주요기능", LONG_TEXT, false),
                sel("functions", "기능 구분", MULTI_SELECT, false, "조회", "등록", "수정", "삭제", "관리", "출력", "기타"));
        put(ItemType.SCREEN_IO, sel("io", "입출력", SELECT, true, "입력", "출력", "입출력"), f("data_type", "데이터 타입", TEXT, false),
                f("length", "길이", NUMBER, false), f("mandatory", "필수", BOOLEAN, false), f("description", "설명", TEXT, false));
        put(ItemType.PROCESS, f("summary", "개요", LONG_TEXT, false));
        put(ItemType.PROGRAM, sel("program_type", "프로그램 유형", SELECT, true, "온라인", "배치", "공통", "인터페이스"),
                f("description", "설명", LONG_TEXT, true), f("source_path", "소스 위치", TEXT, false));
        put(ItemType.PROGRAM_IO, sel("io", "입출력", SELECT, true, "입력", "출력"), f("data_type", "데이터 타입", TEXT, false),
                f("length", "길이", NUMBER, false), f("description", "설명", TEXT, false));
        put(ItemType.INTERFACE, f("sender", "송신 시스템", TEXT, true), f("receiver", "수신 시스템", TEXT, true),
                sel("method", "방식", SELECT, true, "실시간", "배치", "파일", "DB링크"), f("cycle", "주기", TEXT, false),
                f("description", "설명", LONG_TEXT, false));
        put(ItemType.TABLE, f("description", "설명", LONG_TEXT, false)); // code = physical name, name = logical name
        put(ItemType.TABLE_COLUMN, f("data_type", "데이터 타입", TEXT, true), f("length", "길이", TEXT, false), f("pk", "PK", BOOLEAN, false),
                f("nullable", "NULL 허용", BOOLEAN, false), f("default_value", "기본값", TEXT, false), f("description", "설명", TEXT, false));
        put(ItemType.UNIT_TEST, f("scenario", "테스트 내용", LONG_TEXT, true), f("expected", "예상 결과", LONG_TEXT, true),
                sel("result", "결과", SELECT, false, "미수행", "성공", "실패"), f("tested_on", "수행일", DATE, false));
        put(ItemType.RULE, f("content", "규칙 내용", LONG_TEXT, true), f("basis", "근거", TEXT, false));
    }

    private DefaultTemplates() {}

    static List<FieldDef> fields(ItemType type) {
        return FIELDS.get(type);
    }

    /**
     * Whether items of the type start with a co-edited document: the 화면 (V27__documents.sql turns it on for projects made
     * before it) and the types whose content is one.
     */
    static boolean document(ItemType type) {
        return type == ItemType.SCREEN || type.body() == ItemType.Body.DOCUMENT;
    }

    private static void put(ItemType type, FieldDef... defs) {
        FIELDS.put(type, List.of(defs));
    }

    private static FieldDef f(String key, String label, FieldType type, boolean required) {
        return new FieldDef(key, label, type, Map.of(), required, null);
    }

    private static FieldDef sel(String key, String label, FieldType type, boolean required, String... choices) {
        return new FieldDef(key, label, type, Map.of("choices", new ArrayList<>(List.of(choices))), required, null);
    }
}
