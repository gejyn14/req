package req.excel;

import java.util.List;
import java.util.Map;

/**
 * What a commit would do, row by row, in sheet and row order (blank rows left out). {@code action} is CREATE, UPDATE,
 * SKIP or ERROR; {@code changes} maps a target to {@code [old, new]} as display text (old null on CREATE); an ERROR row
 * lists why and a commit leaves it out. {@code linksAdded} and {@code linksRemoved}: the links the row's link cells make
 * and remove (each cell is the item's whole set of its column's links). {@code notListed}: rows that are no data rows of
 * a 화면설명 import (their code is no screen in the list), read past and counted in {@code summary.skip} without a row each.
 */
public record ImportPreview(List<Row> rows, Summary summary, int notListed) {

    public record Row(int sheet, int rowNum, String action, String code, Map<String, List<String>> changes, List<Error> errors,
            String note, int linksAdded, int linksRemoved) {

        /** A row that changes no links. */
        public Row(int sheet, int rowNum, String action, String code, Map<String, List<String>> changes, List<Error> errors, String note) {
            this(sheet, rowNum, action, code, changes, errors, note, 0, 0);
        }
    }

    public record Error(String target, String code, String message) {}

    public record Summary(int create, int update, int skip, int error, int linksAdded, int linksRemoved) {

        /** A summary of rows that change no links. */
        public Summary(int create, int update, int skip, int error) {
            this(create, update, skip, error, 0, 0);
        }
    }
}
