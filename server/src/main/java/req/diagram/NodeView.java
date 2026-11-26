package req.diagram;

/**
 * Where an item sits in a diagram. {@code hidden}: taken off this diagram, its place kept. {@code version}: the diagram's
 * version when the node was last written; a client keeps the higher of two copies.
 */
public record NodeView(long itemId, double x, double y, boolean hidden, long version) {}
