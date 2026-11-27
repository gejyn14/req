package req.excel;

import java.util.List;
import java.util.UUID;

/**
 * A commit: what it did, the batch that did it (its history rows carry the id), and the rows it left out as errors, with
 * {@code errorFile} the upload id of those rows as a workbook ({@code GET /api/imports/{id}/file}), null without errors.
 */
public record ImportResult(ImportPreview.Summary summary, UUID batchId, List<ImportPreview.Row> errors, UUID errorFile) {}
