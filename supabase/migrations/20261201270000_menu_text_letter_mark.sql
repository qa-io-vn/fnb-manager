-- The rule of a menu text and of a display name refuses every bidirectional control (ADR-080, ADR-081; found by pgTAP
-- 343 and 346). app.menu_text_valid listed U+200E, U+200F, U+202A to U+202E and U+2066 to U+2069 but not the Arabic
-- letter mark U+061C, the third invisible mark of the Unicode Bidi_Control set, which turns the direction of the text
-- around it as the right-to-left mark U+200F does. A store name, a brand name or an English menu text carrying it
-- passed every check and reached receipts, Zalo messages and the apps. The rule now refuses it too; the table checks
-- that call the rule (stores, brands and the six menu tables) take it at the next write of a row.

create or replace function app.menu_text_valid(p_text text, p_max integer)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(app.native_text_valid(p_text, p_max) and p_text !~ U&'[\061C\200E\200F\202A-\202E\2066-\2069]', false);
$$;

comment on function app.menu_text_valid(text, integer) is 'a menu text the editor writes (ADR-080), and through app.display_name_valid an owner''s display name (ADR-081): 1 to p_max characters, no leading or trailing space, no control character (so one line) and no bidirectional control (the Unicode Bidi_Control set: U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069); markup is kept as text';
