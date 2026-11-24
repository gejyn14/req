package req.excel;

import java.util.List;
import java.util.UUID;

/** A commit: what it did, the batch that did it (its history rows carry the id), and the rows it left out as errors. */
public record ImportResult(ImportPreview.Summary summary, UUID batchId, List<ImportPreview.Row> errors) {}
