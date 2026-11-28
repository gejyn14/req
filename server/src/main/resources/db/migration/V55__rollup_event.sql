-- 이력's EVENT row beside a status a roll-up rule set (req.flow.Rollup): which rule, the status, and what held
alter table item_history drop constraint item_history_event_field;
alter table item_history add constraint item_history_event_field
  check (op <> 'EVENT' or field in ('round','answer','impact','not_applicable','review','proposal','rollup')) not valid;
