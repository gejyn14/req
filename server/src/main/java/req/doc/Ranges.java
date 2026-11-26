package req.doc;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/**
 * Clock ranges [start, end) of one Yjs client, kept sorted and merged (no two touch). Typing adds at the end, which
 * stays O(1); anything else is a binary search and a shift.
 */
public final class Ranges {

    private long[] starts = new long[2];
    private long[] ends = new long[2];
    private int size;

    public void add(long start, long end) {
        if (end <= start) return;
        if (size > 0 && start >= starts[size - 1]) {
            if (start <= ends[size - 1]) {
                ends[size - 1] = Math.max(ends[size - 1], end);
                return;
            }
            append(start, end);
            return;
        }
        int first = firstEndingAtOrAfter(start);
        int last = first;
        while (last < size && starts[last] <= end) last++;
        if (first == last) {
            insertAt(first, start, end);
            return;
        }
        long s = Math.min(start, starts[first]);
        long e = Math.max(end, ends[last - 1]);
        starts[first] = s;
        ends[first] = e;
        int removed = last - first - 1;
        if (removed > 0) {
            System.arraycopy(starts, last, starts, first + 1, size - last);
            System.arraycopy(ends, last, ends, first + 1, size - last);
            size -= removed;
        }
    }

    public void addAll(Ranges other) {
        for (int i = 0; i < other.size; i++) add(other.starts[i], other.ends[i]);
    }

    /** Every clock of {@code other} is in these. */
    public boolean contains(Ranges other) {
        for (int i = 0; i < other.size; i++) {
            int at = firstEndingAtOrAfter(other.starts[i] + 1);
            if (at == size || starts[at] > other.starts[i] || ends[at] < other.ends[i]) return false;
        }
        return true;
    }

    /** The end of the range that starts at 0 (0 when none does): the client's clock in a state vector. */
    public long runFromZero() {
        return size > 0 && starts[0] == 0 ? ends[0] : 0;
    }

    public boolean isEmpty() {
        return size == 0;
    }

    /** Each range as {start, end}, in order. */
    public List<long[]> pairs() {
        List<long[]> out = new ArrayList<>(size);
        for (int i = 0; i < size; i++) out.add(new long[] {starts[i], ends[i]});
        return out;
    }

    /** The index of the first range whose end is at or after {@code clock}: the one {@code clock} could touch. */
    private int firstEndingAtOrAfter(long clock) {
        int lo = 0;
        int hi = size;
        while (lo < hi) {
            int mid = (lo + hi) >>> 1;
            if (ends[mid] < clock) lo = mid + 1;
            else hi = mid;
        }
        return lo;
    }

    private void append(long start, long end) {
        grow();
        starts[size] = start;
        ends[size] = end;
        size++;
    }

    private void insertAt(int i, long start, long end) {
        grow();
        System.arraycopy(starts, i, starts, i + 1, size - i);
        System.arraycopy(ends, i, ends, i + 1, size - i);
        starts[i] = start;
        ends[i] = end;
        size++;
    }

    private void grow() {
        if (size < starts.length) return;
        starts = Arrays.copyOf(starts, size * 2);
        ends = Arrays.copyOf(ends, size * 2);
    }
}
