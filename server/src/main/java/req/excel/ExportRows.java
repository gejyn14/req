package req.excel;

import java.util.Collection;
import req.meta.ItemType;
import req.meta.LinkType;

/** Where one export reads each chunk: the live tables ({@link ExportRepository}) or a baseline's copy ({@link FrozenExportRows}). */
interface ExportRows {

    void items(Chunk out, long projectId, ItemType type, Collection<Long> ids);

    void userNames(Chunk out, Collection<Long> ids);

    void itemCodes(Chunk out, Collection<Long> ids);

    void links(Chunk out, Collection<Long> ids, Collection<LinkType> types);

    void reqItemLinks(Chunk out, Collection<Long> ids);

    void openThreads(Chunk out, Collection<Long> ids);

    void files(Chunk out, Collection<Long> ids);

    void impactSources(Chunk out, Collection<Long> ids);

    /** The 현행 분석 marks: the items not reviewed yet, and each item's count of proposals. */
    void analysis(Chunk out, Collection<Long> ids);
}
