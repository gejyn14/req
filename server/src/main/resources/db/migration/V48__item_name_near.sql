-- F1: a search more than 1,000 items match puts the names nearest it after the code matches (SearchRepository.nearNames),
-- a walk of this index in trigram distance order cut at a few hundred, instead of scoring every match.
create index item_name_near on item using gist (name gist_trgm_ops) where deleted_at is null;
