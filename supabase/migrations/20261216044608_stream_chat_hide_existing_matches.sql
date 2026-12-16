-- Hide pre-filter matches from the public and member feeds without guessing who sent them.
-- This immutable predicate processes only its argument and reads no tables.
grant execute on function public.stream_chat_restricted(text) to anon, authenticated;
create policy stream_chat_hide_existing_matches on public.stream_chat_messages
  as restrictive for select to anon, authenticated
  using (not public.stream_chat_restricted(display_name) and not public.stream_chat_restricted(body));
