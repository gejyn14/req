package req.excel;

/**
 * One spreadsheet column (0-based, A = 0) and what it fills: a field address ({@code code}, {@code name}, {@code biz},
 * {@code system}, {@code origin}, {@code owner}, {@code status}, {@code fields.<key>}), {@code parent} (a child's parent
 * code), or a mark column {@code fields.<key>=<choice>} of a MULTI_SELECT field: a cell marked on adds that choice.
 */
public record ColumnMap(int col, String target) {}
