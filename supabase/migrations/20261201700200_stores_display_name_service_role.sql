-- service_role may no longer update stores.display_name (follow-up of #350, ADR-081): the owner's display name is
-- written only by owner_set_store_name, and packages/sync never names the column (STORE_UPDATE_COLUMNS). service_role
-- held UPDATE on the whole table, which covers every column, so the table grant is replaced by a column grant on every
-- other column; a column added later needs its own grant to be updated by service_role. Select, insert and the rest
-- are unchanged.

do $$
declare
  v_columns text;
begin
  select string_agg(quote_ident(a.attname), ', ' order by a.attnum) into v_columns
  from pg_attribute a
  where a.attrelid = 'public.stores'::regclass and a.attnum > 0 and not a.attisdropped and a.attname <> 'display_name';
  revoke update on public.stores from service_role;
  execute format('grant update (%s) on public.stores to service_role', v_columns);
end;
$$;
