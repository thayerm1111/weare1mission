begin;
set local role service_role;
-- Run in a rollback-only transaction as service_role. Use reserved documentation addresses.
do $test$
declare
  s uuid:=gen_random_uuid();
  n uuid:=gen_random_uuid();
  guest uuid;
  ban uuid;
  ip1 inet:='192.0.2.76';
  ip2 inet:='2001:db8::2';
  who text:=s::text||'@example.invalid';
  other_mail text:=n::text||'@example.invalid';
  msg uuid:=gen_random_uuid();
  scope text:=repeat('c',64);
begin
  if has_table_privilege('anon','public.stream_attendees','select')
    or has_table_privilege('authenticated','public.stream_entry_blocks','select')
    or has_function_privilege('authenticated','public.stream_moderate_attendee(uuid,uuid,text)','execute')
    or has_function_privilege('anon','public.stream_admission(uuid,uuid,inet,text,text)','execute')
    or has_function_privilege('anon','public.post_admitted_stream_chat(uuid,uuid,inet,uuid,text,boolean,text,text,uuid)','execute')
    then raise exception 'public privilege'; end if;
  guest:=(public.stream_admission(null,null,ip1,'Test Guest',who)->>'id')::uuid;
  assert guest is not null;
  assert (public.stream_admission(guest,s,ip1,null,null)->>'id')=guest::text;
  assert (public.stream_admission(guest,n,ip1,null,null)->>'denied')='ended';
  assert (public.stream_admission(guest,s,ip2,null,null)->>'denied')='expired';
  assert not public.stream_moderate_attendee(guest,n,'meeting');
  assert public.stream_moderate_attendee(guest,s,'remove');
  assert public.post_admitted_stream_chat(guest,s,ip1,msg,'Hi',false,scope,scope,null)='rejoin';
  assert (public.stream_admission(guest,s,ip1,null,null)->>'denied')='remove';
  guest:=(public.stream_admission(null,s,ip1,'Test Guest',who)->>'id')::uuid;
  assert public.stream_moderate_attendee(guest,s,'meeting');
  assert (public.stream_admission(null,s,ip1,'Other Name',other_mail)->>'denied')='meeting';
  assert (public.stream_admission(null,s,ip2,'Other Name',who)->>'denied')='meeting';
  guest:=(public.stream_admission(null,n,ip1,'Test Guest',who)->>'id')::uuid;
  assert public.stream_moderate_attendee(guest,n,'permanent');
  assert (public.stream_admission(null,null,ip1,'Other Name',other_mail)->>'denied')='permanent';
  assert (public.stream_admission(null,n,ip2,'Other Name',who)->>'denied')='permanent';
  select id into strict ban from public.stream_entry_blocks where email=who and session_id is null;
  assert public.stream_moderate_attendee(ban,null,'unblock');
  assert (public.stream_admission(guest,n,ip1,null,null)->>'denied')='permanent';
  guest:=(public.stream_admission(null,n,ip1,'Test Guest',who)->>'id')::uuid;
  assert guest is not null;
  update public.stream_chat_settings set paused=true where singleton;
  assert public.post_admitted_stream_chat(guest,n,ip1,msg,'🔥',false,scope,scope,null)='paused';
  assert public.post_admitted_stream_chat(null,n,ip1,msg,'🔥',true,scope,scope,null)='paused';
  update public.stream_chat_settings set paused=false where singleton;
  assert public.post_admitted_stream_chat(guest,n,ip1,msg,'🔥',false,scope,scope,null)='sent';
  assert exists(select 1 from public.stream_chat_messages where id=msg and display_name='Test G.' and body='🔥');
end $test$;
rollback;
