-- V11__comment_search_text.sql
-- Comments are searched by what a reader sees: the body without its @[name](user:id) mention tokens (the name in a token
-- is only what the writer saw, and the id is noise), lower-cased like item.search_text.
alter table comment add column search_body text
  generated always as (lower(regexp_replace(body, '@\[[^\[\]]*\]\(user:\d+\)', '', 'g'))) stored;
drop index comment_search;
create index comment_search on comment using gin (search_body gin_trgm_ops);
