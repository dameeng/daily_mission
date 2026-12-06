-- =====================================================================
-- 017. 방을 만들 때 "✅ 미션 그룹 / 🍊 여행방"을 고른다 + 여행방 설정(방장)
--   - create_trip: 여행방 만들기 (016에서 지웠던 것을 다시). 만든 사람이 방장
--     016처럼 모두 나가도 방은 지우지 않는다 (고정 방 "🍊 제주 여행"이 사라지지 않게)
--   - join_trip: 방장이 없는 방(고정 방)에 처음 들어온 사람이 방장이 된다
--   - rename_trip / transfer_trip_owner / kick_trip_member: 방장만
-- =====================================================================

create or replace function public.create_trip(p_name text)
returns public.trips language plpgsql security definer set search_path = '' as $$
declare t public.trips;
begin
  if auth.uid() is null then raise exception '다시 로그인해 주세요'; end if;
  insert into public.trips (name, owner_id) values (trim(p_name), auth.uid()) returning * into t;
  insert into public.trip_members (trip_id, user_id) values (t.id, auth.uid());
  return t;
end $$;

create or replace function public.join_trip(p_code text)
returns public.trips language plpgsql security definer set search_path = '' as $$
declare t public.trips;
begin
  if auth.uid() is null then raise exception '다시 로그인해 주세요'; end if;
  select * into t from public.trips where invite_code = upper(trim(p_code));
  if t.id is null then raise exception '여행 초대코드를 찾을 수 없어요'; end if;
  if not exists (select 1 from public.trip_members where trip_id = t.id and user_id = auth.uid()) then
    insert into public.trip_members (trip_id, user_id) values (t.id, auth.uid());
    insert into public.trip_messages (trip_id, user_id, kind, body)
    values (t.id, auth.uid(), 'system', format('%s님이 여행방에 들어왔어요', public.trip_display_name(t.id, auth.uid())));
  end if;
  if t.owner_id is null then
    update public.trips set owner_id = auth.uid() where id = t.id returning * into t;
  end if;
  return t;
end $$;

-- 여행방 이름 바꾸기 (방장만)
create or replace function public.rename_trip(p_trip uuid, p_name text)
returns public.trips language plpgsql security definer set search_path = '' as $$
declare t public.trips;
begin
  if not exists (select 1 from public.trips where id = p_trip and owner_id = auth.uid()) then
    raise exception '방장만 여행방 이름을 바꿀 수 있어요';
  end if;
  update public.trips set name = trim(p_name) where id = p_trip returning * into t;
  return t;
end $$;

-- 방장 넘기기 (방장만, 여행방 사람에게만)
create or replace function public.transfer_trip_owner(p_trip uuid, p_user uuid)
returns public.trips language plpgsql security definer set search_path = '' as $$
declare t public.trips;
begin
  if not exists (select 1 from public.trips where id = p_trip and owner_id = auth.uid()) then
    raise exception '방장만 방장을 넘길 수 있어요';
  end if;
  if not exists (select 1 from public.trip_members where trip_id = p_trip and user_id = p_user) then
    raise exception '이 여행방 사람에게만 넘길 수 있어요';
  end if;
  update public.trips set owner_id = p_user where id = p_trip returning * into t;
  return t;
end $$;

-- 내보내기 (방장만). 그 사람이 고른 곳은 지우고 일정·채팅은 남긴다
create or replace function public.kick_trip_member(p_trip uuid, p_user uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.trips where id = p_trip and owner_id = auth.uid()) then
    raise exception '방장만 내보낼 수 있어요';
  end if;
  if p_user = auth.uid() then raise exception '나 자신은 내보낼 수 없어요. 여행방 나가기를 이용해 주세요'; end if;
  if not exists (select 1 from public.trip_members where trip_id = p_trip and user_id = p_user) then
    raise exception '이 여행방 사람이 아니에요';
  end if;
  insert into public.trip_messages (trip_id, user_id, kind, body)
  values (p_trip, auth.uid(), 'system', format('%s님이 여행방에서 나갔어요', public.trip_display_name(p_trip, p_user)));
  delete from public.trip_picks where trip_id = p_trip and user_id = p_user;
  delete from public.trip_members where trip_id = p_trip and user_id = p_user;
end $$;

revoke execute on function public.create_trip(text), public.join_trip(text), public.rename_trip(uuid, text),
  public.transfer_trip_owner(uuid, uuid), public.kick_trip_member(uuid, uuid)
from public, anon;
grant execute on function public.create_trip(text), public.join_trip(text), public.rename_trip(uuid, text),
  public.transfer_trip_owner(uuid, uuid), public.kick_trip_member(uuid, uuid)
to authenticated;
