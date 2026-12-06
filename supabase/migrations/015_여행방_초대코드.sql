-- =====================================================================
-- 015. 제주 여행을 미션 그룹에서 떼어내 "여행방"으로 (초대코드로 참여)
--   - trips: 여행방 (이름, 초대코드, 만든 사람)
--   - trip_members: 여행방에 들어온 사람 + 그 사람의 여행 이름·도착·떠남 (014의 trip_members를 대신함)
--   - trip_picks / trip_events / trip_messages: group_id 대신 trip_id
--   014까지의 여행 표는 데이터가 0건이라 지우고 새로 만든다.
-- =====================================================================
drop table if exists public.trip_messages, public.trip_events, public.trip_members, public.trip_picks cascade;
drop function if exists public.check_trip_event(), public.trip_event_message(), public.trip_member_message(),
  public.trip_display_name(uuid, uuid);

create table public.trips (
  id           uuid primary key default gen_random_uuid(),
  name         text not null check (char_length(name) between 1 and 30),
  invite_code  text not null unique default upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)),
  owner_id     uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at   timestamptz not null default now()
);

create table public.trip_members (
  trip_id     uuid not null references public.trips(id) on delete cascade,
  user_id     uuid not null references public.profiles(id) on delete cascade,
  name        text check (name is null or char_length(name) between 1 and 10),
  arrive_at   timestamp,
  leave_at    timestamp,
  joined_at   timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (trip_id, user_id),
  check (arrive_at is null or leave_at is null or arrive_at <= leave_at)
);
create index trip_members_user on public.trip_members (user_id);

create table public.trip_picks (
  trip_id     uuid not null references public.trips(id) on delete cascade,
  user_id     uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  place_id    text not null check (place_id ~ '^p[0-9]{4}$'),
  level       text not null check (level in ('must', 'good', 'maybe')),
  updated_at  timestamptz not null default now(),
  primary key (trip_id, user_id, place_id)
);

create table public.trip_events (
  id          uuid primary key default gen_random_uuid(),
  trip_id     uuid not null references public.trips(id) on delete cascade,
  kind        text not null check (kind in ('stay', 'fixed')),
  title       text not null check (char_length(title) between 1 and 40),
  start_at    timestamp not null,
  end_at      timestamp not null,
  place_id    text check (place_id is null or place_id ~ '^p[0-9]{4}$'),
  lat         double precision check (lat is null or lat between 32 and 35),
  lng         double precision check (lng is null or lng between 125 and 128),
  people      uuid[] not null default '{}',
  day_load    text check (day_load is null or day_load in ('light', 'normal', 'full')),
  memo        text check (memo is null or char_length(memo) <= 300),
  created_by  uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_at  timestamptz not null default now(),
  check (start_at <= end_at)
);
create index trip_events_trip on public.trip_events (trip_id, start_at);

create table public.trip_messages (
  id          bigint generated always as identity primary key,
  trip_id     uuid not null references public.trips(id) on delete cascade,
  user_id     uuid references public.profiles(id) on delete set null default auth.uid(),
  kind        text not null default 'text' check (kind in ('text', 'system')),
  body        text not null check (char_length(body) between 1 and 1000),
  place_id    text check (place_id is null or place_id ~ '^p[0-9]{4}$'),
  created_at  timestamptz not null default now()
);
create index trip_messages_trip on public.trip_messages (trip_id, id);

-- 이 여행방 사람인지
create or replace function public.is_trip_member(tid uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.trip_members where trip_id = tid and user_id = auth.uid());
$$;

-- 권한: 여행방 만들기·참여·나가기는 아래 함수로만. 내 여행 정보는 이름·날짜만 고칠 수 있다
grant select on public.trips to authenticated;
grant select on public.trip_members to authenticated;
grant update (name, arrive_at, leave_at) on public.trip_members to authenticated;
grant select, insert, update, delete on public.trip_picks, public.trip_events to authenticated;
grant select, insert on public.trip_messages to authenticated;
alter table public.trips enable row level security;
alter table public.trip_members enable row level security;
alter table public.trip_picks enable row level security;
alter table public.trip_events enable row level security;
alter table public.trip_messages enable row level security;

create policy "내 여행방 조회" on public.trips for select to authenticated
  using (public.is_trip_member(id));

create policy "여행방 사람 조회" on public.trip_members for select to authenticated
  using (public.is_trip_member(trip_id));
create policy "내 여행 정보 수정" on public.trip_members for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

create policy "여행방 고르기 조회" on public.trip_picks for select to authenticated
  using (public.is_trip_member(trip_id));
create policy "내 고르기 추가" on public.trip_picks for insert to authenticated
  with check (user_id = auth.uid() and public.is_trip_member(trip_id));
create policy "내 고르기 수정" on public.trip_picks for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and public.is_trip_member(trip_id));
create policy "내 고르기 삭제" on public.trip_picks for delete to authenticated
  using (user_id = auth.uid());

-- 숙소·고정 일정: 같이 가는 사람이니 여행방 누구나 추가·수정·삭제
create policy "여행 일정 조회" on public.trip_events for select to authenticated
  using (public.is_trip_member(trip_id));
create policy "여행 일정 추가" on public.trip_events for insert to authenticated
  with check (public.is_trip_member(trip_id) and created_by = auth.uid());
create policy "여행 일정 수정" on public.trip_events for update to authenticated
  using (public.is_trip_member(trip_id)) with check (public.is_trip_member(trip_id));
create policy "여행 일정 삭제" on public.trip_events for delete to authenticated
  using (public.is_trip_member(trip_id));

-- 채팅: 여행방 사람끼리 보고, 내 이름으로 일반 메시지만 쓴다 (안내 메시지는 함수·트리거만)
create policy "여행 채팅 조회" on public.trip_messages for select to authenticated
  using (public.is_trip_member(trip_id));
create policy "여행 채팅 쓰기" on public.trip_messages for insert to authenticated
  with check (kind = 'text' and user_id = auth.uid() and public.is_trip_member(trip_id));

-- 같은 여행방 사람의 프로필(닉네임·사진)도 볼 수 있게 (미션 그룹이 달라도)
drop policy if exists "같은 여행방 프로필 조회" on public.profiles;
create policy "같은 여행방 프로필 조회" on public.profiles for select to authenticated
  using (exists (
    select 1 from public.trip_members a join public.trip_members b on a.trip_id = b.trip_id
    where a.user_id = auth.uid() and b.user_id = profiles.id));

-- 여행에서 쓰는 이름 (여행 이름 > 닉네임)
create or replace function public.trip_display_name(p_trip uuid, p_user uuid)
returns text language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select t.name from public.trip_members t where t.trip_id = p_trip and t.user_id = p_user),
    (select p.nickname from public.profiles p where p.id = p_user),
    '누군가');
$$;

-- 여행방 만들기: 만든 사람이 첫 번째 사람
create or replace function public.create_trip(p_name text)
returns public.trips language plpgsql security definer set search_path = '' as $$
declare t public.trips;
begin
  if auth.uid() is null then raise exception '다시 로그인해 주세요'; end if;
  insert into public.trips (name, owner_id) values (trim(p_name), auth.uid()) returning * into t;
  insert into public.trip_members (trip_id, user_id) values (t.id, auth.uid());
  return t;
end $$;

-- 초대코드로 여행방 참여 (이미 들어와 있으면 그대로)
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
  return t;
end $$;

-- 여행방 나가기: 내 고르기는 지우고, 일정·채팅은 남긴다. 마지막 사람이면 여행방도 지운다
create or replace function public.leave_trip(p_trip uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.trip_members where trip_id = p_trip and user_id = auth.uid()) then return; end if;
  insert into public.trip_messages (trip_id, user_id, kind, body)
  values (p_trip, auth.uid(), 'system', format('%s님이 여행방을 나갔어요', public.trip_display_name(p_trip, auth.uid())));
  delete from public.trip_picks where trip_id = p_trip and user_id = auth.uid();
  delete from public.trip_members where trip_id = p_trip and user_id = auth.uid();
  update public.trips set owner_id = (select user_id from public.trip_members where trip_id = p_trip order by joined_at limit 1)
  where id = p_trip and owner_id = auth.uid();
end $$;

-- 사람이 아무도 없는 여행방은 지운다 (나가기·회원 탈퇴 모두)
create or replace function public.drop_empty_trip()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.trip_members where trip_id = old.trip_id) then
    delete from public.trips where id = old.trip_id;
  end if;
  return null;
end $$;
create trigger drop_empty_trip after delete on public.trip_members
  for each row execute function public.drop_empty_trip();

-- 일정에 새로 넣은 사람은 그 여행방 사람이어야 한다 (이미 있던 사람은 나갔어도 그대로 둔다)
create or replace function public.check_trip_event()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (
    select 1 from unnest(new.people) u
    where (tg_op = 'INSERT' or not (u = any(old.people)))
      and not exists (select 1 from public.trip_members m where m.trip_id = new.trip_id and m.user_id = u)
  ) then
    raise exception '여행방 사람만 일정에 넣을 수 있어요';
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger check_trip_event before insert or update on public.trip_events
  for each row execute function public.check_trip_event();

-- 일정이 바뀌면 채팅에 안내 메시지를 남긴다
create or replace function public.trip_event_message()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  r public.trip_events;
  verb text := case tg_op when 'INSERT' then '추가했어요' when 'UPDATE' then '바꿨어요' else '지웠어요' end;
begin
  if tg_op = 'DELETE' then r := old; else r := new; end if;
  -- 여행방이 통째로 지워질 때(연쇄 삭제)는 남기지 않는다
  if not exists (select 1 from public.trips t where t.id = r.trip_id) then return null; end if;
  -- 내용이 그대로면(탈퇴로 만든 사람만 비워질 때 등) 남기지 않는다
  if tg_op = 'UPDATE' and (old.title, old.start_at, old.end_at, old.people, old.place_id, old.memo, old.day_load)
     is not distinct from (new.title, new.start_at, new.end_at, new.people, new.place_id, new.memo, new.day_load) then
    return null;
  end if;
  insert into public.trip_messages (trip_id, user_id, kind, body)
  values (r.trip_id, auth.uid(), 'system',
          format('%s님이 %s %s "%s"을(를) %s', public.trip_display_name(r.trip_id, auth.uid()),
                 to_char(r.start_at, 'FMMM/FMDD'), case r.kind when 'stay' then '숙소' else '일정' end, r.title, verb));
  return null;
end $$;
create trigger trip_event_message after insert or update or delete on public.trip_events
  for each row execute function public.trip_event_message();

-- 여행 날짜를 정하면 채팅에 안내 메시지를 남긴다 (이름만 바꿀 때는 남기지 않는다)
create or replace function public.trip_member_message()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.updated_at := now();
  if new.arrive_at is not null and new.leave_at is not null
     and (old.arrive_at is distinct from new.arrive_at or old.leave_at is distinct from new.leave_at) then
    insert into public.trip_messages (trip_id, user_id, kind, body)
    values (new.trip_id, new.user_id, 'system',
            format('%s님이 여행 날짜를 %s ~ %s로 정했어요', coalesce(new.name, public.trip_display_name(new.trip_id, new.user_id)),
                   to_char(new.arrive_at, 'FMMM/FMDD HH24:MI'), to_char(new.leave_at, 'FMMM/FMDD HH24:MI')));
  end if;
  return new;
end $$;
create trigger trip_member_message before update on public.trip_members
  for each row execute function public.trip_member_message();

-- 함수 권한: 여행방 함수는 로그인한 사람만, 트리거 함수는 아무도 직접 못 부르게
revoke execute on function public.create_trip(text), public.join_trip(text), public.leave_trip(uuid),
  public.is_trip_member(uuid)
from public, anon;
grant execute on function public.create_trip(text), public.join_trip(text), public.leave_trip(uuid),
  public.is_trip_member(uuid)
to authenticated;
revoke execute on function public.check_trip_event(), public.trip_event_message(), public.trip_member_message(),
  public.drop_empty_trip(), public.trip_display_name(uuid, uuid)
from public, anon, authenticated;

-- 채팅 새 메시지를 바로 받기 (Realtime). 표를 새로 만들었으니 다시 등록
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'trip_messages') then
    alter publication supabase_realtime add table public.trip_messages;
  end if;
end $$;
