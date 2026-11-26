-- 버전 기록 thins out (req.doc.DocThinner): every version of the last 7 days, the last of each day to 90 days, the last
-- of each week before. A version a restore came from in the last 7 days stays too: restored_at is when 이 버전으로
-- 되돌리기 last took its content.
alter table doc_snapshot add column restored_at timestamptz;
