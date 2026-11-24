package req.excel;

import java.util.Map;

/** One item as the export reads it: core values already as display text (업무, 현행 시스템 and 담당자 by name). */
record ItemData(long id, String code, String name, String bizName, String systemName, String ownerName, String status, String origin,
        String parentCode, Map<String, Object> fields) {}
