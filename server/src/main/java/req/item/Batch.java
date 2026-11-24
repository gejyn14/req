package req.item;

import java.util.List;

/** Everything one client action changes. Missing lists are empty. */
public record Batch(List<NewItem> creates, List<FieldEdit> edits, List<Long> deletes, List<Long> restores, List<Move> moves) {

    public Batch {
        creates = creates == null ? List.of() : creates;
        edits = edits == null ? List.of() : edits;
        deletes = deletes == null ? List.of() : deletes;
        restores = restores == null ? List.of() : restores;
        moves = moves == null ? List.of() : moves;
    }
}
