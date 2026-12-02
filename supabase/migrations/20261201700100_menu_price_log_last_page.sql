-- The price log's last page (follow-up of #350): app.manager_menu_price_log returned a next_before cursor when the last
-- page held exactly p_limit rows, so the counter asked for one more, empty page. It now reads p_limit + 1 rows and gives
-- next_before only when that extra row exists; the entries, the checks and the grants are unchanged.

create or replace function app.manager_menu_price_log(p_store_id uuid, p_before bigint default null, p_limit integer default 50)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_store public.stores;
  v_brand public.brands;
  v_entries jsonb;
  v_more boolean;
begin
  if p_limit is null or p_limit not between 1 and 200 or (p_before is not null and p_before < 1) then
    raise exception 'a page of the price log holds 1 to 200 rows, before a positive id' using errcode = '22023';
  end if;
  v_store := app.counter_store(p_store_id, array['owner', 'manager']::public.tenant_role[]);
  v_brand := app.store_offer_brand(v_store.id);
  select coalesce(jsonb_agg(app.menu_price_change_json(x.c) order by (x.c).id desc) filter (where x.n <= p_limit), '[]'::jsonb),
         coalesce(bool_or(x.n > p_limit), false)
    into v_entries, v_more
  from (
    select c, row_number() over (order by c.id desc) as n from public.menu_price_changes c
    where c.brand_id = v_brand.id and (p_before is null or c.id < p_before)
    order by c.id desc
    limit p_limit + 1
  ) x;
  return jsonb_build_object(
    'store_id', v_store.id,
    'brand_id', v_brand.id,
    'entries', v_entries,
    'next_before', case when v_more then (v_entries -> (p_limit - 1) ->> 'id')::bigint end
  );
end;
$$;
