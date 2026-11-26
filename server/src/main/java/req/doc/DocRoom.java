package req.doc;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.locks.ReentrantLock;
import req.doc.DocRepository.Facts;
import req.sync.Outbound;

/**
 * The sockets open on one document and what the server knows of its stored state. Everything but {@code facts} is
 * guarded by {@code lock}, which is held from an update's row number to its relay, so the stored order is the order
 * every member gets.
 */
final class DocRoom {

    /** One socket in the room. */
    static final class Member {
        final DocRoom room;
        final Outbound out;
        final long userId;
        final String name;
        final String color;
        /** The Yjs client ids this socket sent awareness for. */
        final Set<Long> clients = new LinkedHashSet<>();
        final Rate messages;
        /** May change the document, as last checked. */
        volatile boolean writer;
        /** Has been sent the stored state: what is sent to it after this follows it. */
        volatile boolean live;
        /** The people whose @chips this socket's next stored update puts in (MENTIONS). */
        final Set<Long> claim = new LinkedHashSet<>();

        Member(DocRoom room, Outbound out, long userId, String name, String color, Rate messages) {
            this.room = room;
            this.out = out;
            this.userId = userId;
            this.name = name;
            this.color = color;
            this.messages = messages;
        }
    }

    /** A whole state asked of one member, said to hold every update up to {@code seq}. */
    record Grant(Member member, long seq, long bytes, int count, long atNanos) {}

    /** {@code actor} put in @chips of {@code users} with the update stored as {@code seq} (or one stored before it). */
    record Claim(long seq, long actor, Set<Long> users) {}

    /** The latest awareness state of one Yjs client, already stamped with its user. */
    record Presence(Member owner, long clock, String state) {}

    final long itemId;
    final ReentrantLock lock = new ReentrantLock();
    final Rate appends;
    volatile Facts facts;

    boolean loaded;
    boolean closed;
    final Map<String, Member> members = new LinkedHashMap<>();
    final Map<Long, Presence> awareness = new HashMap<>();
    /** Every struct and delete of the latest snapshot and the updates stored after it. */
    Coverage coverage = new Coverage();
    long head;
    /** Updates stored since the latest snapshot: their total size and count. */
    long sinceBytes;
    int sinceCount;
    long lastAppendNanos;
    Member lastAppender;
    /** The highest update a readable copy was asked for (or is stored with). */
    long readableAsked;
    /** When the oldest update past {@link #readableAsked} was stored. */
    long unaskedSinceNanos;
    /** The highest update a readable copy that came holds. */
    long readableStored;
    /** The member last asked for the readable copy; null once it left. */
    Member readableFrom;
    /** Claims no readable copy has held yet, oldest first. */
    final List<Claim> claims = new ArrayList<>();
    Grant grant;
    long nextGrantNanos;
    long emptySinceNanos;

    DocRoom(long itemId, Facts facts, Rate appends) {
        this.itemId = itemId;
        this.facts = facts;
        this.appends = appends;
    }
}
