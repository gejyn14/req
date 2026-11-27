-- 확인요청's 한마디: what the BA asks the 현업 to look at, kept with the round it opened (W2c, F30).
alter table confirm_round add column note text check (char_length(note) <= 2000);
