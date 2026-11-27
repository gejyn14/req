-- F46: the PM role, which reads items like 조회 and registers teams.
alter table app_user drop constraint app_user_role_check;
alter table app_user add constraint app_user_role_check check (role in ('ADMIN','PM','BA','DEV','BUSINESS','VIEWER'));
