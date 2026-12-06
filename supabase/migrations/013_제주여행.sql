-- =====================================================================
-- 013 제주 여행: 가고 싶은 곳 고르기 (2026-12-06)
--   - 장소 목록(1028곳)은 앱 파일(src/data/jeju_places.json)에 있고, 여기에는 "누가 무엇을 골랐는지"만 저장한다
--   - 고르기 단계: must(⭐ 꼭) / good(👍 좋음) / maybe(💤 시간 나면)
--   - 같은 그룹 사람끼리 서로 고른 것을 볼 수 있다
-- SQL Editor 에 붙여넣고 한 번 실행하세요.
-- =====================================================================

create table if not exists public.trip_picks (
  group_id    uuid not null references public.groups(id) on delete cascade,
  user_id     uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  place_id    text not null check (place_id ~ '^p[0-9]{4}$'),
  level       text not null check (level in ('must', 'good', 'maybe')),
  updated_at  timestamptz not null default now(),
  primary key (group_id, user_id, place_id)
);

grant select, insert, update, delete on public.trip_picks to authenticated;
alter table public.trip_picks enable row level security;

drop policy if exists "그룹 고르기 조회" on public.trip_picks;
create policy "그룹 고르기 조회" on public.trip_picks for select to authenticated
  using (public.is_group_member(group_id));
drop policy if exists "내 고르기 추가" on public.trip_picks;
create policy "내 고르기 추가" on public.trip_picks for insert to authenticated
  with check (user_id = auth.uid() and public.is_group_member(group_id));
drop policy if exists "내 고르기 수정" on public.trip_picks;
create policy "내 고르기 수정" on public.trip_picks for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and public.is_group_member(group_id));
drop policy if exists "내 고르기 삭제" on public.trip_picks;
create policy "내 고르기 삭제" on public.trip_picks for delete to authenticated
  using (user_id = auth.uid());
