-- 답할 댓글 (L1) holds the open threads that @-name the user until they answer: the comments that name one person.
create index comment_mentions on comment using gin (mentions) where deleted_at is null;
