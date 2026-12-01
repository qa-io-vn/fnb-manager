-- The rule of a menu text and of a display name keeps one line and nothing invisible, whatever the database's locale
-- (ADR-080, ADR-081; security review of the menu editor, 2026-12-01). app.menu_text_valid relied on [[:cntrl:]] for
-- one line, but under the stacks' ICU locale the class matches neither the line separator U+2028 nor the paragraph
-- separator U+2029, so a menu name or an English text could carry a line break the apps draw (app.display_name_valid
-- refused the two itself; the menu texts did not). The rule also let through characters that show nothing and can
-- make two names look the same: the zero-width space U+200B, the word joiner U+2060, the invisible operators U+2061 to
-- U+2064 and the zero-width no-break space U+FEFF (a byte order mark, which a trim does not remove). It now refuses
-- them by code point, beside the Bidi_Control set. The zero-width non-joiner and joiner (U+200C, U+200D) stay: emoji
-- sequences and some scripts need them. The table checks that call the rule (the menu tables' English and group
-- columns, stores.display_name and brands_display_name_plain through app.display_name_valid) take it at the next
-- write of a row; no row is checked again.

create or replace function app.menu_text_valid(p_text text, p_max integer)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(app.native_text_valid(p_text, p_max)
    and p_text !~ U&'[\061C\200B\200E\200F\2028\2029\202A-\202E\2060-\2064\2066-\2069\FEFF]', false);
$$;

comment on function app.menu_text_valid(text, integer) is 'a menu text the editor writes (ADR-080), and through app.display_name_valid an owner''s display name (ADR-081): 1 to p_max characters, no leading or trailing space, no control character, no line or paragraph separator (U+2028, U+2029, refused by code point whatever the locale, so one line), no bidirectional control (the Unicode Bidi_Control set: U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069) and no invisible character that could make two texts look the same (U+200B, U+2060 to U+2064, U+FEFF; the joiners U+200C and U+200D stay for emoji and scripts); markup is kept as text';
