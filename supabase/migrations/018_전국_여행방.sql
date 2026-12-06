-- =====================================================================
-- 018. 새로 만드는 여행방은 우리나라 어디든 (전국 지도 + 직접 추가한 장소 + 정한 날짜)
--   - trips.kind: jeju(고정 🍊 제주 여행: 제주 796곳 목록, 12/30~1/5) / free(새로 만든 방)
--   - trips.start_date / end_date: 여행 날짜 (최대 31일)
--   - trip_places: 여행방마다 직접 추가한 장소 (카카오 검색으로 고르거나 지도를 길게 눌러 추가)
--     id 는 'u' + 32자리 (제주 목록 장소 id 'p0001' 과 겹치지 않게)
--   - 고르기·일정·채팅의 장소 id 와 일정 좌표 범위를 전국으로 넓힌다
-- =====================================================================
alter table public.trips add column if not exists kind text not null default 'free' check (kind in ('jeju', 'free'));
alter table public.trips add column if not exists start_date date;
alter table public.trips add column if not exists end_date date;
alter table public.trips drop constraint if exists trips_dates_check;
alter table public.trips add constraint trips_dates_check
  check (start_date is null or end_date is null or (start_date <= end_date and end_date - start_date <= 30));

-- 지금까지 만든 방(고정 🍊 제주 여행)은 제주 방
update public.trips set kind = 'jeju', start_date = '2026-12-30', end_date = '2027-01-05' where kind = 'free' and start_date is null;

create table if not exists public.trip_places (
  id          text primary key default 'u' || replace(gen_random_uuid()::text, '-', ''),
  trip_id     uuid not null references public.trips(id) on delete cascade,
  name        text not null check (char_length(name) between 1 and 60),
  cat         text not null default 'tour' check (cat in ('tour', 'nature', 'food', 'cafe', 'bar', 'stay', 'shop')),
  address     text check (address is null or char_length(address) <= 200),
  lat         double precision not null check (lat between 32.5 and 39),
  lng         double precision not null check (lng between 123.5 and 132),
  kakao_id    text check (kakao_id is null or kakao_id ~ '^[0-9]{1,20}$'),
  memo        text check (memo is null or char_length(memo) <= 200),
  created_by  uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at  timestamptz not null default now(),
  check (id ~ '^u[0-9a-f]{32}$')
);
create index if not exists trip_places_trip on public.trip_places (trip_id, created_at);

grant select, insert, delete on public.trip_places to authenticated;
alter table public.trip_places enable row level security;
drop policy if exists "여행 장소 조회" on public.trip_places;
create policy "여행 장소 조회" on public.trip_places for select to authenticated
  using (public.is_trip_member(trip_id));
drop policy if exists "여행 장소 추가" on public.trip_places;
create policy "여행 장소 추가" on public.trip_places for insert to authenticated
  with check (public.is_trip_member(trip_id) and created_by = auth.uid());
drop policy if exists "여행 장소 삭제" on public.trip_places;
create policy "여행 장소 삭제" on public.trip_places for delete to authenticated
  using (public.is_trip_member(trip_id));

-- 장소를 지우면 그 장소 고르기는 지우고, 일정에서는 장소 연결만 푼다 (일정 자체는 남긴다)
create or replace function public.trip_place_deleted()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from public.trip_picks where trip_id = old.trip_id and place_id = old.id;
  update public.trip_events set place_id = null where trip_id = old.trip_id and place_id = old.id;
  return null;
end $$;
drop trigger if exists trip_place_deleted on public.trip_places;
create trigger trip_place_deleted after delete on public.trip_places
  for each row execute function public.trip_place_deleted();
revoke execute on function public.trip_place_deleted() from public, anon, authenticated;

-- 장소 id: 제주 목록(p0001) 또는 직접 추가한 장소(u...)
alter table public.trip_picks drop constraint if exists trip_picks_place_id_check;
alter table public.trip_picks add constraint trip_picks_place_id_check check (place_id ~ '^(p[0-9]{4}|u[0-9a-f]{32})$');
alter table public.trip_events drop constraint if exists trip_events_place_id_check;
alter table public.trip_events add constraint trip_events_place_id_check check (place_id is null or place_id ~ '^(p[0-9]{4}|u[0-9a-f]{32})$');
alter table public.trip_messages drop constraint if exists trip_messages_place_id_check;
alter table public.trip_messages add constraint trip_messages_place_id_check check (place_id is null or place_id ~ '^(p[0-9]{4}|u[0-9a-f]{32})$');
-- 일정 좌표: 제주 → 우리나라 전체
alter table public.trip_events drop constraint if exists trip_events_lat_check;
alter table public.trip_events add constraint trip_events_lat_check check (lat is null or lat between 32.5 and 39);
alter table public.trip_events drop constraint if exists trip_events_lng_check;
alter table public.trip_events add constraint trip_events_lng_check check (lng is null or lng between 123.5 and 132);

-- 여행방 만들기: 이름과 날짜를 함께 받는다 (새 방은 전국 여행방)
drop function if exists public.create_trip(text);
create or replace function public.create_trip(p_name text, p_start date, p_end date)
returns public.trips language plpgsql security definer set search_path = '' as $$
declare t public.trips;
begin
  if auth.uid() is null then raise exception '다시 로그인해 주세요'; end if;
  if p_start is null or p_end is null then raise exception '여행 날짜를 정해 주세요'; end if;
  if p_end < p_start then raise exception '끝나는 날이 시작하는 날보다 빨라요'; end if;
  if p_end - p_start > 30 then raise exception '여행은 31일까지 정할 수 있어요'; end if;
  insert into public.trips (name, owner_id, kind, start_date, end_date)
  values (trim(p_name), auth.uid(), 'free', p_start, p_end) returning * into t;
  insert into public.trip_members (trip_id, user_id) values (t.id, auth.uid());
  return t;
end $$;
revoke execute on function public.create_trip(text, date, date) from public, anon;
grant execute on function public.create_trip(text, date, date) to authenticated;
