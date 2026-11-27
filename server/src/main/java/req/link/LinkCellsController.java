package req.link;

import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import req.auth.UserPrincipal;
import req.common.ApiException;
import req.item.ItemLabel;
import req.item.ItemService;

/** The list's link cells over REST: a paste, a fill, a clear or a typed edit of link columns is one request. */
@RestController
class LinkCellsController {

    record CellBody(Long itemId, String column, String text) {}

    record CellsBody(List<CellBody> cells) {}

    record IdCellBody(Long itemId, String column, List<Long> ids) {}

    record RestoreBody(List<IdCellBody> cells) {}

    /** One cell: the other ends it holds now, what it added and removed, or why it changed nothing. */
    record CellAnswer(long itemId, String column, List<ItemLabel> codes, List<ItemLabel> added, List<ItemLabel> removed,
            LinkCells.Refusal error) {}

    /** The links written, as the list's socket sends them ({@code links} message), so the sender's list shows them at once. */
    record Changed(List<LinkView> added, List<Long> removed, List<ItemLabel> ends) {}

    record Answer(List<CellAnswer> cells, Changed links) {}

    private final LinkCells cells;

    LinkCellsController(LinkCells cells) {
        this.cells = cells;
    }

    @PostMapping("/api/projects/{p}/link-cells")
    Answer apply(UserPrincipal u, @PathVariable long p, @RequestBody CellsBody b) {
        if (b == null || b.cells() == null) throw invalid();
        checkSize(b.cells().size());
        List<LinkCells.Cell> in = b.cells().stream().map(c -> {
            if (c == null || c.itemId() == null) throw invalid();
            return new LinkCells.Cell(c.itemId(), null, c.column(), c.text());
        }).toList();
        return answer(cells.apply(u, p, in));
    }

    /** 되돌리기 of the links an edit removed: by id, added back, nothing removed. */
    @PostMapping("/api/projects/{p}/link-cells/restore")
    Answer restore(UserPrincipal u, @PathVariable long p, @RequestBody RestoreBody b) {
        if (b == null || b.cells() == null) throw invalid();
        checkSize(b.cells().size());
        List<LinkCells.IdCell> in = b.cells().stream().map(c -> {
            if (c == null || c.itemId() == null || c.ids() == null) throw invalid();
            return new LinkCells.IdCell(c.itemId(), c.column(), c.ids());
        }).toList();
        return answer(cells.restore(u, p, in));
    }

    private static Answer answer(LinkCells.Applied a) {
        List<CellAnswer> out = a.cells().stream()
                .map(d -> new CellAnswer(d.itemId(), d.column(), d.now(), d.added(), d.removed(), d.refusal())).toList();
        return new Answer(out, new Changed(a.added(), a.removed().stream().map(LinkView::id).toList(), a.ends()));
    }

    /** A request holds as many cells as a client batch may (an import, bound by its rows, calls LinkCells itself). */
    private static void checkSize(int n) {
        if (n > ItemService.MAX_CELLS) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_REQUEST", "한 번에 " + ItemService.MAX_CELLS + "칸까지 바꿀 수 있습니다.");
        }
    }

    private static ApiException invalid() {
        return new ApiException(HttpStatus.BAD_REQUEST, "INVALID_REQUEST", "칸 목록이 필요합니다.");
    }
}
