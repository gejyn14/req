package req.impact;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import req.change.Change;
import req.change.Lane;
import req.change.LaneHandler;
import req.change.Queued;
import req.change.Summary;
import req.impact.ImpactRepository.End;
import req.impact.ImpactRepository.Flagged;
import req.impact.ImpactRepository.OwnerSource;
import req.impact.ImpactRepository.Source;
import req.inbox.Inbox;
import req.inbox.Note;
import req.inbox.NoteKind;
import req.meta.LinkType;

/**
 * The IMPACT lane: 영향확인 flags (P4, P4a, O3, O7). A content change or delete of an item is a change of its source, the
 * item or a child's parent; the newest change of each source in the pass flags what it reaches within {@code hops}
 * ({@link ImpactRepository#propagate}). One hop by default: at two, a 신규 hub 테이블 flagged 9,634 items of U1's 50,050
 * (docs/perf/phase2.md). Only USER changes come here (Lanes), so an import flags nothing.
 *
 * <p>The same pass writes the owners' IMPACT notes (P5a), one per owner and source, through {@link Inbox#write}.
 */
@Component
class ImpactReactor implements LaneHandler {

    /** Sources per statement; a pass with more runs several statements in its one transaction. */
    static final int MAX_SOURCES = 200;

    private final ImpactRepository repo;
    private final Inbox inbox;
    private final ApplicationEventPublisher events;
    private final int hops;

    ImpactReactor(ImpactRepository repo, Inbox inbox, ApplicationEventPublisher events, @Value("${req.impact.hops:1}") int hops) {
        this.repo = repo;
        this.inbox = inbox;
        this.events = events;
        this.hops = hops;
    }

    @Override
    public Lane lane() {
        return Lane.IMPACT;
    }

    @Override
    public void handle(List<Queued> rows) {
        Map<Long, End> ends = repo.ends(linkEnds(rows));
        Map<Long, Map<Long, Source>> byProject = new TreeMap<>();
        for (Queued q : rows) {
            for (Change c : q.changes()) {
                Caused caused = switch (c) {
                    case Change.Content x -> new Caused(x.parentId() == null ? x.itemId() : x.parentId(), x.summary());
                    case Change.Deleted x -> new Caused(x.parentId() == null ? x.itemId() : x.parentId(), x.summary());
                    case Change.Linked x -> linked(x, ends);
                    default -> null;
                };
                if (caused == null) continue;
                Source s = new Source(caused.sourceId(), q.cause().actorId(), q.cause().at(), caused.summary());
                byProject.computeIfAbsent(q.projectId(), k -> new LinkedHashMap<>()).merge(caused.sourceId(), s, Source::then);
            }
        }
        byProject.forEach((projectId, sources) -> {
            List<Source> all = new ArrayList<>(sources.values());
            Set<Long> flagged = new LinkedHashSet<>();
            Set<OwnerSource> owners = new LinkedHashSet<>();
            for (int i = 0; i < all.size(); i += MAX_SOURCES) {
                for (Flagged f : repo.propagate(projectId, all.subList(i, Math.min(all.size(), i + MAX_SOURCES)), hops)) {
                    flagged.add(f.itemId());
                    if (f.ownerId() != null) owners.add(new OwnerSource(f.ownerId(), f.sourceId()));
                }
            }
            repo.dropUnkept(sources.keySet());
            if (flagged.isEmpty()) return;
            ImpactChangedEvent e = new ImpactChangedEvent(projectId, repo.counts(flagged));
            publishAfterCommit(events, e);
            inbox.write(notes(projectId, sources, owners));
        });
    }

    /**
     * P5a: one IMPACT note per owner of a flagged item and per source, about the source, counting the owner's open flags
     * from it now (all of them, not only this pass's). Written in this transaction: the count is exact only beside the
     * flags it counts, and a crash rolls the flags and their notes back together.
     */
    private List<Note> notes(long projectId, Map<Long, Source> sources, Set<OwnerSource> owners) {
        Set<Long> ownerIds = new LinkedHashSet<>();
        Set<Long> sourceIds = new LinkedHashSet<>();
        for (OwnerSource o : owners) {
            ownerIds.add(o.ownerId());
            sourceIds.add(o.sourceId());
        }
        List<Note> notes = new ArrayList<>();
        repo.openOwned(sourceIds, ownerIds).forEach((o, open) -> {
            if (!owners.contains(o)) return;
            Source s = sources.get(o.sourceId());
            notes.add(new Note(o.ownerId(), projectId, NoteKind.IMPACT, o.sourceId(), s.actorId(), open.count(), s.at(), Map.of(), open.summary()));
        });
        return notes;
    }

    /** The item a change is a change of, and what it did. */
    private record Caused(long sourceId, Summary summary) {}

    /** The ends of the pass's links, for {@link #linked}. */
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
     * A link added or removed is a change of the end that depends on it, the end an 영향확인 travels to along it
     * (LinkType.Impact), or of that end's parent: "관련 요구사항 추가: REQ-B-0042", "C0 관련 요구사항 삭제: …". Null when an
     * end is gone.
     */
    private static Caused linked(Change.Linked x, Map<Long, End> ends) {
        boolean down = x.type().impact() == LinkType.Impact.DOWNSTREAM;
        End mine = ends.get(down ? x.toId() : x.fromId());
        End other = ends.get(down ? x.fromId() : x.toId());
        if (mine == null || other == null) return null;
        String label = down ? x.type().reverseLabel() : x.type().forwardLabel();
        String what = (mine.parentId() == null ? "" : mine.code() + " ") + label + (x.kind() == Change.LinkKind.ADDED ? " 추가" : " 삭제");
        Summary said = Summary.of(new Summary.Line("link:" + x.type() + ":" + mine.id() + ":" + other.id(), what, null, other.code(), null));
        return new Caused(mine.parentId() == null ? mine.id() : mine.parentId(), said);
    }

    static void publishAfterCommit(ApplicationEventPublisher events, Object e) {
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCommit() {
                events.publishEvent(e);
            }
        });
    }
}
