-- The first-login guide on the home shows until the user closes it (then: when), and comes back when they ask for it in
-- 도움말. Written only by req.home.Guide.
alter table app_user add column guide_closed_at timestamptz;
