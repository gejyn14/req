-- B is the main screen now: every user gets it, new ones too. A stays for an admin to switch back to (화면 A/B 바꾸기).
alter table app_user alter column ui_variant set default 'B';
update app_user set ui_variant = 'B' where ui_variant <> 'B';
