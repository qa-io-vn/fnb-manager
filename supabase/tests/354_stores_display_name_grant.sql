-- service_role cannot update stores.display_name (migration stores_display_name_service_role, follow-up of #350):
-- the owner's display name is written only by owner_set_store_name. Techniques: equivalence partitions of the columns
-- (display_name against the columns the sync writes); a behavioural check (the update is refused 42501 as service_role,
-- the sync's update of name still runs); authenticated and anon keep no update.
begin;
select plan(7);

select ok(not has_column_privilege('service_role', 'public.stores', 'display_name', 'UPDATE'),
  'service_role holds no update on stores.display_name (it held the table''s update before)');
select ok(not has_table_privilege('service_role', 'public.stores', 'UPDATE'), 'nor an update on the whole table');
select ok(has_column_privilege('service_role', 'public.stores', 'name', 'UPDATE')
  and has_column_privilege('service_role', 'public.stores', 'active', 'UPDATE')
  and has_column_privilege('service_role', 'public.stores', 'last_seen_at', 'UPDATE')
  and has_column_privilege('service_role', 'public.stores', 'raw', 'UPDATE'),
  'it keeps the update of the columns the sync writes');
select ok(has_table_privilege('service_role', 'public.stores', 'SELECT') and has_table_privilege('service_role', 'public.stores', 'INSERT'),
  'it keeps select and insert');
select ok(not has_column_privilege('authenticated', 'public.stores', 'display_name', 'UPDATE')
  and not has_column_privilege('anon', 'public.stores', 'display_name', 'UPDATE'), 'no client role updates it either');

set local role service_role;
select throws_ok($$update public.stores set display_name = 'Tên do máy chủ ghi' where false$$, '42501', null,
  'an update of display_name as service_role is refused');
select lives_ok($$update public.stores set name = name, last_seen_at = last_seen_at where false$$,
  'an update of the sync''s columns as service_role runs');
reset role;

select * from finish();
rollback;
