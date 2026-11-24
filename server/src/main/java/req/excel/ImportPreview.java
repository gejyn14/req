package req.excel;

import java.util.List;
import java.util.Map;

/**
 * What a commit would do, row by row, in sheet and row order (blank rows left out). {@code action} is CREATE, UPDATE,
 * SKIP or ERROR; {@code changes} maps a target to {@code [old, new]} as display text (old null on CREATE); an ERROR row
 * lists why and a commit leaves it out. {@code notListed}: rows that are no data rows of a 화면설명 import (their code is no
 * screen in the list), read past and counted in {@code summary.skip} without a row each.
 */
public record ImportPreview(List<Row> rows, Summary summary, int notListed) {

    public record Row(int sheet, int rowNum, String action, String code, Map<String, List<String>> changes, List<Error> errors,
            String note) {}

    public record Error(String target, String code, String message) {}

    public record Summary(int create, int update, int skip, int error) {}
}
