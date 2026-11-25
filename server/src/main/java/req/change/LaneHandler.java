package req.change;

import java.util.List;

/** One lane's reaction. Runs inside the lane's transaction; throwing rolls the reaction back and puts the rows back. */
public interface LaneHandler {

    Lane lane();

    /** Must converge whatever order rows arrive in and however often a crashed pass repeats. */
    void handle(List<Queued> rows);
}
