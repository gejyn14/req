package req.change;

/** One reactor's queue: each lane drains its own rows on its own thread, so a slow one never delays another. */
public enum Lane { FLOW, IMPACT, NOTIFY }
