package req.excel;

import java.util.Collection;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import req.meta.ItemType;
import req.meta.LinkType;

/**
 * The rows of a list compared with another point: each from the list's own point, and a row only the other point has
 * (삭제 since a 기준선, or 추가 after the one the list is opened at) from that point. Such a row shows what its point
 * holds: no comment, file or 영향확인 count comes from the list's point for it.
 */
final class ComparedExportRows implements ExportRows {

    private final ExportRows own;
    private final ExportRows other;
    private final Set<Long> fromOther = new HashSet<>();

    ComparedExportRows(ExportRows own, ExportRows other) {
        this.own = own;
        this.other = other;
    }

    @Override
    public void items(Chunk out, long projectId, ItemType type, Collection<Long> ids) {
        own.items(out, projectId, type, ids);
        List<Long> missing = ids.stream().filter(id -> !out.items.containsKey(id)).toList();
        if (missing.isEmpty()) return;
        other.items(out, projectId, type, missing);
        for (Long id : missing) if (out.items.containsKey(id)) fromOther.add(id);
    }

    private List<Long> owned(Collection<Long> ids) {
        return ids.stream().filter(id -> !fromOther.contains(id)).toList();
    }

    private List<Long> others(Collection<Long> ids) {
        return ids.stream().filter(fromOther::contains).toList();
    }

    @Override
    public void userNames(Chunk out, Collection<Long> ids) {
        own.userNames(out, ids);
        other.userNames(out, ids.stream().filter(id -> !out.userNames.containsKey(id)).toList());
    }

    @Override
    public void itemCodes(Chunk out, Collection<Long> ids) {
        own.itemCodes(out, ids);
        List<Long> missing = ids.stream().filter(id -> !out.itemCodes.containsKey(id)).toList();
        if (!missing.isEmpty()) other.itemCodes(out, missing);
    }

    @Override
    public void links(Chunk out, Collection<Long> ids, Collection<LinkType> types) {
        own.links(out, owned(ids), types);
        List<Long> theirs = others(ids);
        if (!theirs.isEmpty()) other.links(out, theirs, types);
    }

    @Override
    public void reqItemLinks(Chunk out, Collection<Long> ids) {
        own.reqItemLinks(out, owned(ids));
        List<Long> theirs = others(ids);
        if (!theirs.isEmpty()) other.reqItemLinks(out, theirs);
    }

    @Override
    public void openThreads(Chunk out, Collection<Long> ids) {
        own.openThreads(out, owned(ids));
    }

    @Override
    public void files(Chunk out, Collection<Long> ids) {
        own.files(out, owned(ids));
    }

    @Override
    public void impactSources(Chunk out, Collection<Long> ids) {
        own.impactSources(out, owned(ids));
    }

    @Override
    public void analysis(Chunk out, Collection<Long> ids) {
        own.analysis(out, owned(ids));
    }
}
