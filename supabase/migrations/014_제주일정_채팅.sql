-- =====================================================================
-- 014 제주 여행: 사람별 여행 정보 · 숙소와 고정 일정 · 여행 채팅 (2026-12-06)
--   - trip_members  : 사람마다 여행에서 쓸 이름, 도착·떠나는 시각 (본인만 고침)
--   - trip_events   : 숙소(stay)와 고정 일정(fixed). 누가 가는지(people)를 같이 저장. 그룹 누구나 고침
--   - trip_messages : 여행 채팅. 일정을 바꾸면 안내 메시지(system)가 자동으로 남는다
--   시각은 제주 현지 시각 그대로(timestamp, 시간대 없음) 저장한다
-- SQL Editor 에 붙여넣고 한 번 실행하세요.
-- =====================================================================

create table if not exists public.trip_members (
  group_id    uuid not null references public.groups(id) on delete cascade,
  user_id     uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  name        text check (name is null or char_length(name) between 1 and 10),
  arrive_at   timestamp,
  leave_at    timestamp,
  updated_at  timestamptz not null default now(),
  primary key (group_id, user_id),
  check (arrive_at is null or leave_at is null or arrive_at <= leave_at)
);

create table if not exists public.trip_events (
  id          uuid primary key default gen_random_uuid(),
  group_id    uuid not null references public.groups(id) on delete cascade,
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
create index if not exists trip_events_group on public.trip_events (group_id, start_at);

create table if not exists public.trip_messages (
  id          bigint generated always as identity primary key,
  group_id    uuid not null references public.groups(id) on delete cascade,
  user_id     uuid references public.profiles(id) on delete set null default auth.uid(),
  kind        text not null default 'text' check (kind in ('text', 'system')),
  body        text not null check (char_length(body) between 1 and 1000),
  place_id    text check (place_id is null or place_id ~ '^p[0-9]{4}$'),
  created_at  timestamptz not null default now()
);
create index if not exists trip_messages_group on public.trip_messages (group_id, id);

grant select, insert, update on public.trip_members to authenticated;
grant select, insert, update, delete on public.trip_events to authenticated;
grant select, insert on public.trip_messages to authenticated;
alter table public.trip_members enable row level security;
alter table public.trip_events enable row level security;
alter table public.trip_messages enable row level security;

-- 여행 정보: 그룹 사람끼리 보고, 자기 것만 바꾼다
drop policy if exists "여행 정보 조회" on public.trip_members;
create policy "여행 정보 조회" on public.trip_members for select to authenticated
  using (public.is_group_member(group_id));
drop policy if exists "내 여행 정보 추가" on public.trip_members;
create policy "내 여행 정보 추가" on public.trip_members for insert to authenticated
  with check (user_id = auth.uid() and public.is_group_member(group_id));
drop policy if exists "내 여행 정보 수정" on public.trip_members;
create policy "내 여행 정보 수정" on public.trip_members for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and public.is_group_member(group_id));

-- 숙소·고정 일정: 같이 가는 사람이니 그룹 누구나 추가·수정·삭제
drop policy if exists "여행 일정 조회" on public.trip_events;
create policy "여행 일정 조회" on public.trip_events for select to authenticated
  using (public.is_group_member(group_id));
drop policy if exists "여행 일정 추가" on public.trip_events;
create policy "여행 일정 추가" on public.trip_events for insert to authenticated
  with check (public.is_group_member(group_id) and created_by = auth.uid());
drop policy if exists "여행 일정 수정" on public.trip_events;
create policy "여행 일정 수정" on public.trip_events for update to authenticated
  using (public.is_group_member(group_id)) with check (public.is_group_member(group_id));
drop policy if exists "여행 일정 삭제" on public.trip_events;
create policy "여행 일정 삭제" on public.trip_events for delete to authenticated
  using (public.is_group_member(group_id));

-- 채팅: 그룹 사람끼리 보고, 내 이름으로 일반 메시지만 쓴다 (안내 메시지는 트리거만)
drop policy if exists "여행 채팅 조회" on public.trip_messages;
create policy "여행 채팅 조회" on public.trip_messages for select to authenticated
  using (public.is_group_member(group_id));
drop policy if exists "여행 채팅 쓰기" on public.trip_messages;
create policy "여행 채팅 쓰기" on public.trip_messages for insert to authenticated
  with check (kind = 'text' and user_id = auth.uid() and public.is_group_member(group_id));

-- 일정에 새로 넣은 사람은 그 그룹 사람이어야 한다 (이미 있던 사람은 그룹을 나갔어도 그대로 둔다)
create or replace function public.check_trip_event()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (
    select 1 from unnest(new.people) u
    where (tg_op = 'INSERT' or not (u = any(old.people)))
      and not exists (select 1 from public.group_members m where m.group_id = new.group_id and m.user_id = u)
  ) then
    raise exception '그룹 사람만 일정에 넣을 수 있어요';
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists check_trip_event on public.trip_events;
create trigger check_trip_event before insert or update on public.trip_events
  for each row execute function public.check_trip_event();

-- 여행에서 쓰는 이름 (여행 이름 > 닉네임)
create or replace function public.trip_display_name(p_group uuid, p_user uuid)
returns text language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select t.name from public.trip_members t where t.group_id = p_group and t.user_id = p_user),
    (select p.nickname from public.profiles p where p.id = p_user),
    '누군가');
$$;

-- 일정이 바뀌면 채팅에 안내 메시지를 남긴다
create or replace function public.trip_event_message()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  r public.trip_events;
  verb text := case tg_op when 'INSERT' then '추가했어요' when 'UPDATE' then '바꿨어요' else '지웠어요' end;
begin
  if tg_op = 'DELETE' then r := old; else r := new; end if;
  -- 그룹이 통째로 지워질 때(연쇄 삭제)는 남기지 않는다
  if not exists (select 1 from public.groups g where g.id = r.group_id) then return null; end if;
  -- 내용이 그대로면(탈퇴로 만든 사람만 비워질 때 등) 남기지 않는다
  if tg_op = 'UPDATE' and (old.title, old.start_at, old.end_at, old.people, old.place_id, old.memo, old.day_load)
     is not distinct from (new.title, new.start_at, new.end_at, new.people, new.place_id, new.memo, new.day_load) then
    return null;
  end if;
  insert into public.trip_messages (group_id, user_id, kind, body)
  values (r.group_id, auth.uid(), 'system',
          format('%s님이 %s %s "%s"을(를) %s', public.trip_display_name(r.group_id, auth.uid()),
                 to_char(r.start_at, 'FMMM/FMDD'), case r.kind when 'stay' then '숙소' else '일정' end, r.title, verb));
  return null;
end $$;
drop trigger if exists trip_event_message on public.trip_events;
create trigger trip_event_message after insert or update or delete on public.trip_events
  for each row execute function public.trip_event_message();

-- 여행 날짜를 정하면 채팅에 안내 메시지를 남긴다 (이름만 바꿀 때는 남기지 않는다)
create or replace function public.trip_member_message()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.updated_at := now();
  if new.arrive_at is not null and new.leave_at is not null
     and (tg_op = 'INSERT' or old.arrive_at is distinct from new.arrive_at or old.leave_at is distinct from new.leave_at) then
    insert into public.trip_messages (group_id, user_id, kind, body)
    values (new.group_id, new.user_id, 'system',
            format('%s님이 여행 날짜를 %s ~ %s로 정했어요', coalesce(new.name, public.trip_display_name(new.group_id, new.user_id)),
                   to_char(new.arrive_at, 'FMMM/FMDD HH24:MI'), to_char(new.leave_at, 'FMMM/FMDD HH24:MI')));
  end if;
  return new;
end $$;
drop trigger if exists trip_member_message on public.trip_members;
create trigger trip_member_message before insert or update on public.trip_members
  for each row execute function public.trip_member_message();

-- 트리거 함수는 앱에서 직접 부를 수 없게 한다
revoke execute on function public.check_trip_event(), public.trip_event_message(), public.trip_member_message(),
  public.trip_display_name(uuid, uuid)
from public, anon, authenticated;

-- 채팅 새 메시지를 바로 받기 (Realtime)
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'trip_messages') then
    alter publication supabase_realtime add table public.trip_messages;
  end if;
end $$;
