package req.item;

/** A 명세's alias: its 소속's code and its number under it, two digits at least (TMP-SCR-12-01). */
public final class Alias {

    private Alias() {}

    public static String of(String ownerCode, int seq) {
        return ownerCode + "-" + String.format("%02d", seq);
    }
}
