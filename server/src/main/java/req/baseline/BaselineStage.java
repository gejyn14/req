package req.baseline;

/** One 단계 of the project's list, in its order: what a 기준선 stands for. {@code baselines}: how many stand for it. */
public record BaselineStage(long id, String name, int position, int baselines) {}
