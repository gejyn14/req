-- 회원 가입 (req.auth.SignupService): a request sent from the login page, waiting for a 관리자 or PM. It is never an
-- account: approving it makes the app_user row, with the password chosen here, and deletes the request; refusing deletes
-- it. A login is unique here, and each table's insert refuses one the other holds (SignupRepository, UserRepository).
create table signup_request (
  id bigint generated always as identity primary key,
  login text not null unique check (length(login) between 1 and 50),
  display_name text not null check (length(display_name) between 1 and 50),
  department text not null default '' check (length(department) <= 100),
  password_hash text not null,
  -- the role asked for: never a staff one (Role.staff)
  role text not null check (role in ('BA','DEV','BUSINESS','VIEWER')),
  created_at timestamptz not null);
