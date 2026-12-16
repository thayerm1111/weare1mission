-- Run against a disposable database with stream chat migrations applied.
-- The test leaves neither public messages nor test blocks behind.
begin;
set local role service_role;
do $$
declare
  sample text;
  viewer uuid := gen_random_uuid();
  first_browser text := encode(sha256(gen_random_uuid()::text::bytea), 'hex');
  other_browser text := encode(sha256(gen_random_uuid()::text::bytea), 'hex');
  network text := gen_random_uuid()::text;
  msg uuid := gen_random_uuid();
  original_count bigint := (select count(*) from public.stream_chat_messages);
begin
  foreach sample in array array['FTC', 'is this f.T.c.?', 'F T C', 'ＦＴＣ', 'Federal Trade Commission',
      'unregulated broker', 'UN-REGULATED BROKERS!', 'broker is unregulated', 'broker not regulated',
      'Scam!', 'scammers', 'scammed', 's.c.a.m', 's c a m', U&'s\200bca\200bm', 'scamming', 'scams'] loop
    if not public.stream_chat_restricted(sample) then raise exception 'Missed %', sample; end if;
  end loop;
  foreach sample in array array['Watch the FT chart', 'Is this broker regulated?', 'scampi', 'leftcoast',
      'Can you show us camera 2?', 'is this regulated?', 'I lost money', 'Broker?', 'Hello'] loop
    if public.stream_chat_restricted(sample) then raise exception 'False positive %', sample; end if;
  end loop;
  if public.post_moderated_stream_chat(msg, 'Tester', 'FTC', false, network, first_browser, viewer) <> 'blocked'
    then raise exception 'First message'; end if;
  if public.post_moderated_stream_chat(msg, 'Renamed', 'Hello', false, network, first_browser, null) <> 'blocked'
    then raise exception 'Sign out or rename bypass'; end if;
  if public.post_moderated_stream_chat(msg, 'Tester', 'Hi', false, network, other_browser, viewer) <> 'blocked'
    then raise exception 'Account bypass'; end if;
  if (select count(*) from public.stream_chat_messages) <> original_count then raise exception 'Visible rejected post'; end if;
  update public.stream_chat_settings set paused = false;
  if public.post_moderated_stream_chat(msg, 'Tester', 'Hi', false, network, other_browser, null) <> 'sent'
    then raise exception 'Unrelated viewer on shared network'; end if;
  perform public.post_moderated_stream_chat(msg, 'Tester', 'Hi', false, network, other_browser, null);
  if (select count(*) from public.stream_chat_messages) <> original_count + 1 then raise exception 'Duplicate'; end if;
  if public.post_moderated_stream_chat(gen_random_uuid(), 'scammer', 'Hi', false, network, other_browser, null) <> 'blocked'
    then raise exception 'Display name'; end if;
  if public.post_moderated_stream_chat(gen_random_uuid(), 'Tester', 'Hi', false, network, other_browser, null) <> 'blocked'
    then raise exception 'Guest reentry'; end if;
  update public.stream_chat_settings set paused = true;
  if public.post_moderated_stream_chat(gen_random_uuid(), 'New', 'Hi', false, network, repeat('d',64), null) <> 'paused'
    then raise exception 'Pause'; end if;
  if public.post_moderated_stream_chat(gen_random_uuid(), 'Host', 'Hello', true, network, repeat('e',64), null) <> 'sent'
    then raise exception 'Host controls'; end if;
end;
$$;
rollback;
