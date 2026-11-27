package req.baseline;

import java.util.List;
import java.util.Map;
import java.util.Objects;
import req.baseline.BaselineRepository.DocSide;
import req.doc.BlockDiff;
import req.meta.ItemType;
import tools.jackson.databind.json.JsonMapper;

/**
 * An item's document between two points: whether each holds one, what its text did block by block (req.doc.BlockDiff,
 * from the readable copies), and whether its drawing changed.
 *
 * <p>Only a 화면 has a drawing. Its drawing changed when the drawings the two copies saw differ; when a copy did not say
 * (one sent before B1, from a document nobody has opened since), when the document took any update in between: a
 * drawing change is never missed for want of a copy.
 */
public record DocumentDiff(boolean before, boolean after, List<BlockDiff.Edit> blocks, boolean drawingChanged) {

    private static final JsonMapper JSON = JsonMapper.shared();

    public boolean changed() {
        return !blocks.isEmpty() || drawingChanged;
    }

    /** Null when neither point holds a document of the item. */
    static DocumentDiff of(ItemType type, DocSide before, DocSide after) {
        if (before == null && after == null) return null;
        boolean sameCopy = before != null && after != null && Objects.equals(before.readable(), after.readable());
        List<BlockDiff.Edit> blocks = sameCopy ? List.of() : BlockDiff.diff(BlockDiff.blocks(doc(before)), BlockDiff.blocks(doc(after)));
        return new DocumentDiff(before != null, after != null, blocks, type == ItemType.SCREEN_IO.parent() && drawingChanged(before, after));
    }

    private static Map<?, ?> doc(DocSide side) {
        return side == null || side.readable() == null ? null : JSON.readValue(side.readable(), Map.class);
    }

    private static boolean drawingChanged(DocSide a, DocSide b) {
        String da = a == null ? null : a.drawing();
        String db = b == null ? null : b.drawing();
        if (da != null && db != null) return !Objects.equals(JSON.readTree(da), JSON.readTree(db));
        return (a == null ? 0 : a.seq()) != (b == null ? 0 : b.seq());
    }
}
