-- The readable copy's markdown (V5c): the client writes it with the ProseMirror JSON, and a list's documents export
-- reads it, so the server never renders a document itself.
alter table doc add column markdown text not null default '';
