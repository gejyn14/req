package req.inbox;

import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.stereotype.Component;
import req.change.Cause;
import req.change.Change;
import req.change.Lane;
import req.change.LaneHandler;
import req.change.Queued;
import req.change.Summary;
import req.inbox.Ask.Audience;

/**
 * The NOTIFY lane: each change's {@link Ask}s resolved to users, one note per (user, item) per event by
 * {@link NoteKind} precedence, written through {@link Inbox#write}. Only USER changes come here ({@code Lanes}), so an
 * import notifies nobody. IMPACT notes are the IMPACT lane's (req.impact.ImpactReactor).
 */
@Component
class NotifyReactor implements LaneHandler {

    private final Recipients recipients;
    private final Inbox inbox;

    NotifyReactor(Recipients recipients, Inbox inbox) {
        this.recipients = recipients;
        this.inbox = inbox;
    }

    @Override
    public Lane lane() {
        return Lane.NOTIFY;
    }

    /** An ask of one queue row; {@code n} is the row's place in the pass. */
    private record Pending(long projectId, Cause cause, Ask ask) {}

    /**
     * One event is the changes of one {@link Cause}, one user's action: a 확인요청's status and round, a reply that
     * mentions, five columns of one table. Two actions are two events, however the pass batched their rows; so is a
     * FLOW reaction, which acts at its own time.
     */
    @Override
    public void handle(List<Queued> rows) {
        Map<Long, Recipients.End> ends = recipients.ends(linkEnds(rows));
        Map<List<Object>, Pending> asks = new LinkedHashMap<>();
        Map<Long, Map<Long, Set<Long>>> answered = new HashMap<>();
        for (Queued q : rows) {
            for (Change c : q.changes()) {
                if (c instanceof Change.Answered x) {
                    answered.computeIfAbsent(q.projectId(), k -> new HashMap<>()).computeIfAbsent(q.cause().actorId(), k -> new HashSet<>()).add(x.itemId());
                }
                for (Ask a : c instanceof Change.Linked x ? Ask.linked(x, ends) : Ask.of(c)) {
                    asks.merge(List.of(q.projectId(), q.cause(), a.kind(), a.itemId(), a.to()), new Pending(q.projectId(), q.cause(), a),
                            NotifyReactor::joinDetail);
                }
            }
        }
        answered.forEach((projectId, byUser) -> inbox.done(projectId, NoteKind.CONFIRM_REQUEST, byUser));
        if (asks.isEmpty()) return;
        List<Pending> pending = List.copyOf(asks.values());

        Set<Long> linkedItems = new HashSet<>();
        Set<Long> ownedItems = new HashSet<>();
        Set<Long> writtenItems = new HashSet<>();
        Set<Long> threads = new HashSet<>();
        for (Pending x : pending) {
            switch (x.ask().to()) {
                case Audience.Linked l -> linkedItems.add(l.itemId());
                case Audience.Item i -> ownedItems.add(i.itemId());
                case Audience.Author w -> writtenItems.add(w.itemId());
                case Audience.Thread t -> threads.add(t.threadId());
                case Audience.Users u -> { }
            }
        }
        Map<Long, Set<Long>> linked = recipients.linked(linkedItems);
        Map<Long, Set<Long>> owners = recipients.ownerAndAuthor(ownedItems);
        Map<Long, Set<Long>> authors = recipients.authors(writtenItems);
        Map<Long, Set<Long>> people = recipients.threadPeople(threads);

        // Per event, (user, item) and family: the note that outranks the others. A thread's note and the item's are two
        // families, so a comment arriving with an edit hides neither. Inbox#write coalesces events of a coalescing kind.
        Map<List<Object>, Note> best = new LinkedHashMap<>();
        for (Pending x : pending) {
            Ask a = x.ask();
            Iterable<Long> users = switch (a.to()) {
                case Audience.Linked l -> linked.getOrDefault(l.itemId(), Set.of());
                case Audience.Item i -> owners.getOrDefault(i.itemId(), Set.of());
                case Audience.Author w -> authors.getOrDefault(w.itemId(), Set.of());
                case Audience.Thread t -> people.getOrDefault(t.threadId(), Set.of());
                case Audience.Users u -> u.ids();
            };
            for (long user : users) {
                Note n = new Note(user, x.projectId(), a.kind(), a.itemId(), x.cause().actorId(), 1, x.cause().at(), a.detail(), a.summary());
                best.merge(List.of(x.projectId(), x.cause(), user, a.itemId(), a.kind().inThread()), n, NotifyReactor::stronger);
            }
        }
        inbox.write(foldLinks(best.values(), ends));
    }

    /** The ends of the pass's links, for {@link Ask#linked}. */
    private static Set<Long> linkEnds(List<Queued> rows) {
        Set<Long> ids = new LinkedHashSet<>();
        for (Queued q : rows) {
            for (Change c : q.changes()) {
                if (c instanceof Change.Linked x) {
                    ids.add(x.fromId());
                    ids.add(x.toId());
                }
            }
        }
        return ids;
    }

    /**
     * One event's link notes to one person, on several items, as one note on the first: a 200-cell paste of links is one
     * note, not 200. Its lines name each item ("PGM-00759 사용 추가: TBL-00140"), and its detail how many items.
     */
    private static List<Note> foldLinks(Collection<Note> notes, Map<Long, Recipients.End> ends) {
        Map<List<Object>, List<Note>> byPerson = new LinkedHashMap<>();
        List<Note> out = new ArrayList<>();
        for (Note n : notes) {
            if (n.kind() == NoteKind.CHANGE && Boolean.TRUE.equals(n.detail().get(Ask.LINK))) {
                byPerson.computeIfAbsent(List.of(n.projectId(), n.userId(), n.actorId(), n.at()), k -> new ArrayList<>()).add(n);
            } else {
                out.add(n);
            }
        }
        Map<Long, String> codes = new HashMap<>();
        for (Recipients.End e : ends.values()) codes.put(e.root(), e.rootCode());
        for (List<Note> group : byPerson.values()) {
            if (group.size() == 1) {
                out.add(group.getFirst());
                continue;
            }
            Summary said = null;
            for (Note n : group) said = Summary.join(said, named(n.summary(), codes.get(n.itemId())));
            Note first = group.getFirst();
            out.add(new Note(first.userId(), first.projectId(), NoteKind.CHANGE, first.itemId(), first.actorId(), 1, first.at(),
                    Map.of(Ask.LINK, true, "items", group.size()), said));
        }
        return out;
    }

    /** The lines, each naming the item first. */
    private static Summary named(Summary s, String code) {
        if (s == null || code == null) return s;
        return new Summary(s.lines().stream().map(l -> new Summary.Line(l.key(), code + " " + l.what(), l.from(), l.to(), l.blocks())).toList(), s.more());
    }

    private static Pending joinDetail(Pending a, Pending b) {
        Map<String, Object> d = new LinkedHashMap<>(a.ask().detail());
        d.putAll(b.ask().detail());
        return new Pending(a.projectId(), a.cause(), new Ask(a.ask().kind(), a.ask().itemId(), a.ask().to(), d,
                Summary.join(a.ask().summary(), b.ask().summary())));
    }

    /** The kind that outranks the other. Two of one kind in one event are counted once, their details joined. */
    private static Note stronger(Note a, Note b) {
        if (a.kind() != b.kind()) return a.kind().outranks(b.kind()) ? a : b;
        Map<String, Object> detail = new LinkedHashMap<>(a.detail());
        detail.putAll(b.detail());
        return new Note(a.userId(), a.projectId(), a.kind(), a.itemId(), a.actorId(), 1, a.at(), detail, Summary.join(a.summary(), b.summary()));
    }
}
