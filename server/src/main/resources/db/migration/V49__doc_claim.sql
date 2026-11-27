-- F1: who put which @chips in with a document's update, kept until a readable copy that holds it is stored, so the mention
-- is still theirs after a restart or after an empty room was forgotten (DocRooms.mentions, DocService.saveReadable).
create table doc_claim (
  id bigint generated always as identity primary key,
  item_id bigint not null references doc on delete cascade,
  seq bigint not null,
  actor bigint not null references app_user,
  users bigint[] not null);
create index doc_claim_item on doc_claim (item_id, seq);
