-- =====================================================================
-- 008 여러 장 인증 (식단처럼 하루 횟수가 정해지지 않은 미션) (2026-12-03)
--   - 인증 방식에 '🍽 여러 장' (multi) 추가
--   - 하루 최대 4장, 사진마다 메모(100자)
--   - 완료 기준: 미션마다 "최소 몇 장" 을 직접 정한다 (1~4장)
--   - 그날 안에는 사진을 지우거나 메모를 고칠 수 있다 (지난날은 못 고침)
--   - checkins 에는 하루 한 줄만 두고, 사진은 checkin_photos 에 여러 장 담는다
--     최소 장수를 채우면 checkins.photo_path 에 대표 사진이 들어가서 "완료" 가 된다
--     (그래서 달력·연속 일수·룰렛 계산은 그대로 쓸 수 있다)
-- SQL Editor 에 붙여넣고 한 번 실행하세요.
-- =====================================================================

-- ---------- 미션: 인증 방식과 최소 장수 ----------
alter table public.missions drop constraint if exists missions_photo_mode_check;
alter table public.missions
  add constraint missions_photo_mode_check check (photo_mode in ('single', 'start_end', 'multi'));
alter table public.missions add column if not exists min_photos int not null default 1;
alter table public.missions drop constraint if exists missions_min_photos_check;
alter table public.missions add constraint missions_min_photos_check check (min_photos between 1 and 4);

-- ---------- 인증: 여러 장 표시 ----------
alter table public.checkins add column if not exists multi boolean not null default false;
alter table public.checkins drop constraint if exists checkins_has_photo;
alter table public.checkins
  add constraint checkins_has_photo check (photo_path is not null or start_photo_path is not null or multi);

create table if not exists public.checkin_photos (
  id          uuid primary key default gen_random_uuid(),
  checkin_id  uuid not null references public.checkins(id) on delete cascade,
  user_id     uuid not null references public.profiles(id) on delete cascade,
  photo_path  text not null check (char_length(photo_path) > 0),
  memo        text check (memo is null or char_length(memo) <= 100),
  created_at  timestamptz not null default now()
);
create index if not exists checkin_photos_checkin_idx on public.checkin_photos (checkin_id, created_at);

-- 여러 장 인증의 완료 상태를 다시 계산한다
--   사진 수 >= 최소 장수 → photo_path 에 첫 사진, completed_at 기록
--   사진이 하나도 없으면 그날 인증 줄을 지운다 (휴일을 다시 쓸 수 있게)
create or replace function public.refresh_multi_checkin(p_checkin uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_cnt int; v_min int; v_first text;
begin
  select count(*) into v_cnt from checkin_photos where checkin_id = p_checkin;
  select photo_path into v_first from checkin_photos where checkin_id = p_checkin order by created_at limit 1;
  select m.min_photos into v_min from checkins c join missions m on m.id = c.mission_id where c.id = p_checkin;
  if v_min is null then return; end if;   -- 인증 줄이 이미 지워진 경우
  perform set_config('app.refreshing_checkin', 'on', true);
  if v_cnt = 0 then
    delete from checkins where id = p_checkin;
  elsif v_cnt >= v_min then
    update checkins set photo_path = v_first, completed_at = coalesce(completed_at, now()) where id = p_checkin;
  else
    update checkins set photo_path = null, completed_at = null where id = p_checkin;
  end if;
  perform set_config('app.refreshing_checkin', 'off', true);
end $$;

-- 인증 등록: 여러 장 방식이면 사진 없이 하루 한 줄만 만든다 (사진은 checkin_photos 로)
create or replace function public.prepare_checkin()
returns trigger language plpgsql set search_path = public as $$
declare v_mode text; v_group uuid;
begin
  new.user_id    := auth.uid();
  new.check_date := (now() at time zone 'Asia/Seoul')::date;
  select photo_mode, group_id into v_mode, v_group
    from missions where id = new.mission_id and user_id = auth.uid() and deleted_at is null;
  if v_mode is null then
    raise exception '내 미션에만 인증할 수 있어요';
  end if;
  if exists (select 1 from holidays where group_id = v_group and user_id = auth.uid() and holiday_date = new.check_date) then
    raise exception '오늘은 휴일이에요. 휴일을 취소하면 인증할 수 있어요';
  end if;
  new.multi := (v_mode = 'multi');
  if v_mode = 'single' then
    if new.photo_path is null then raise exception '인증 사진은 필수예요'; end if;
    new.start_photo_path := null;
    new.started_at       := null;
    new.completed_at     := now();
  elsif v_mode = 'start_end' then
    if new.start_photo_path is null then raise exception '시작 사진이 필요해요'; end if;
    new.photo_path   := null;
    new.started_at   := now();
    new.completed_at := null;
  else
    new.photo_path       := null;
    new.start_photo_path := null;
    new.started_at       := null;
    new.completed_at     := null;
  end if;
  return new;
end $$;

-- 끝 사진 트리거: 여러 장 완료 계산(refresh_multi_checkin)이 고칠 때는 건너뛴다
create or replace function public.finish_checkin()
returns trigger language plpgsql set search_path = public as $$
begin
  if current_setting('app.refreshing_checkin', true) = 'on' then
    return new;
  end if;
  if old.multi then raise exception '여러 장 인증은 사진을 추가해 주세요'; end if;
  if old.user_id <> auth.uid() then raise exception '내 인증만 바꿀 수 있어요'; end if;
  if old.photo_path is not null then raise exception '이미 완료한 인증이에요'; end if;
  if old.check_date <> (now() at time zone 'Asia/Seoul')::date then
    raise exception '자정이 지나서 끝 사진을 올릴 수 없어요';
  end if;
  if new.photo_path is null then raise exception '끝 사진이 필요해요'; end if;
  if now() - old.started_at < interval '10 minutes' then
    raise exception '시작하고 10분이 지나야 끝 사진을 올릴 수 있어요';
  end if;
  new.id               := old.id;
  new.mission_id       := old.mission_id;
  new.user_id          := old.user_id;
  new.check_date       := old.check_date;
  new.start_photo_path := old.start_photo_path;
  new.started_at       := old.started_at;
  new.created_at       := old.created_at;
  new.multi            := old.multi;
  new.completed_at     := now();
  return new;
end $$;

-- 사진 추가·수정·삭제 규칙: 내 여러 장 인증, 오늘 것만, 하루 4장까지
create or replace function public.check_checkin_photo()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_c checkins;
begin
  -- 미션 삭제·그룹 나가기·회원 탈퇴로 함께 지워지는 경우(연쇄 삭제)는 그냥 통과
  if tg_op = 'DELETE' and pg_trigger_depth() > 1 then
    return old;
  end if;
  select * into v_c from checkins where id = coalesce(new.checkin_id, old.checkin_id);
  if tg_op = 'DELETE' and v_c.id is null then
    return old;
  end if;
  if v_c.id is null or v_c.user_id <> auth.uid() or not v_c.multi then
    raise exception '내 여러 장 인증에만 사진을 올릴 수 있어요';
  end if;
  if v_c.check_date <> (now() at time zone 'Asia/Seoul')::date then
    raise exception '지난날 사진은 고칠 수 없어요';
  end if;
  if tg_op = 'INSERT' then
    if (select count(*) from checkin_photos where checkin_id = new.checkin_id) >= 4 then
      raise exception '사진은 하루 4장까지 올릴 수 있어요';
    end if;
    new.user_id    := auth.uid();
    new.created_at := now();
  elsif tg_op = 'UPDATE' then
    -- 메모만 고칠 수 있다
    new.id := old.id; new.checkin_id := old.checkin_id; new.user_id := old.user_id;
    new.photo_path := old.photo_path; new.created_at := old.created_at;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

drop trigger if exists trg_check_checkin_photo on public.checkin_photos;
create trigger trg_check_checkin_photo
before insert or update or delete on public.checkin_photos
for each row execute function public.check_checkin_photo();

-- 사진이 바뀌면 완료 상태 다시 계산
create or replace function public.after_checkin_photo()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.refresh_multi_checkin(coalesce(new.checkin_id, old.checkin_id));
  return null;
end $$;

drop trigger if exists trg_after_checkin_photo on public.checkin_photos;
create trigger trg_after_checkin_photo
after insert or delete on public.checkin_photos
for each row execute function public.after_checkin_photo();

-- ---------- 미션 변경: 최소 장수가 바뀌면 오늘 인증 완료 상태를 다시 계산 ----------
create or replace function public.limit_topic_change()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_today date := (now() at time zone 'Asia/Seoul')::date; v_cid uuid;
begin
  new.group_id   := old.group_id;
  new.user_id    := old.user_id;
  new.created_at := old.created_at;
  if current_setting('app.deleting_mission', true) is distinct from 'on' then
    new.deleted_at := old.deleted_at;
  end if;

  if (new.topic is distinct from old.topic or new.photo_mode is distinct from old.photo_mode
      or new.min_photos is distinct from old.min_photos) and old.deleted_at is not null then
    raise exception '지운 미션은 바꿀 수 없어요';
  end if;

  -- 인증 방식: 언제든지. 오늘 완료 전인 인증(진행 중, 사진 덜 올림)이 있으면 막는다
  if new.photo_mode is distinct from old.photo_mode then
    if exists (select 1 from checkins where mission_id = old.id and check_date = v_today and photo_path is null) then
      raise exception '오늘 아직 완료 전인 인증이 있어요. 완료한 뒤에 인증 방식을 바꿔 주세요';
    end if;
  end if;

  -- 주제: 미션마다 한 달에 한 번
  if new.topic is distinct from old.topic then
    if old.topic_changed_at is not null
       and date_trunc('month', old.topic_changed_at at time zone 'Asia/Seoul')
         = date_trunc('month', now() at time zone 'Asia/Seoul') then
      raise exception '이 미션의 주제는 이번 달에 이미 바꿨어요. 다음 달부터 다시 바꿀 수 있어요';
    end if;
    insert into mission_topic_history (mission_id, topic, photo_mode) values (old.id, old.topic, old.photo_mode);
    new.topic_changed_at := now();
  else
    new.topic_changed_at := old.topic_changed_at;
  end if;

  -- 최소 장수가 바뀌면 오늘 여러 장 인증의 완료 상태를 다시 계산
  if new.min_photos is distinct from old.min_photos then
    select id into v_cid from checkins where mission_id = old.id and check_date = v_today and multi;
    if v_cid is not null then
      -- 미션 줄이 아직 바뀌기 전이라, 새 최소 장수로 직접 계산한다
      perform set_config('app.refreshing_checkin', 'on', true);
      update checkins c
         set photo_path = case when (select count(*) from checkin_photos where checkin_id = v_cid) >= new.min_photos
                               then (select photo_path from checkin_photos where checkin_id = v_cid order by created_at limit 1) end,
             completed_at = case when (select count(*) from checkin_photos where checkin_id = v_cid) >= new.min_photos
                                 then coalesce(c.completed_at, now()) end
       where c.id = v_cid;
      perform set_config('app.refreshing_checkin', 'off', true);
    end if;
  end if;
  return new;
end $$;

-- ---------- 권한 ----------
grant select, insert, update, delete on public.checkin_photos to authenticated;
revoke execute on function public.refresh_multi_checkin(uuid) from public, anon, authenticated;

alter table public.checkin_photos enable row level security;
drop policy if exists "그룹 인증 사진 조회" on public.checkin_photos;
create policy "그룹 인증 사진 조회" on public.checkin_photos for select to authenticated
  using (public.can_see_checkin(checkin_id));
drop policy if exists "내 인증 사진 추가" on public.checkin_photos;
create policy "내 인증 사진 추가" on public.checkin_photos for insert to authenticated
  with check (user_id = auth.uid());
drop policy if exists "내 인증 사진 메모 고치기" on public.checkin_photos;
create policy "내 인증 사진 메모 고치기" on public.checkin_photos for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "내 인증 사진 지우기" on public.checkin_photos;
create policy "내 인증 사진 지우기" on public.checkin_photos for delete to authenticated
  using (user_id = auth.uid());

-- 여러 장 사진도 같은 그룹 사람만 볼 수 있게
drop policy if exists "같은 그룹 사진만 조회" on storage.objects;
create policy "같은 그룹 사진만 조회" on storage.objects for select to authenticated
  using (
    bucket_id = 'checkin-photos'
    and (
      (storage.foldername(objects.name))[1] = auth.uid()::text
      or exists (
        select 1
        from public.checkins c
        join public.missions m on m.id = c.mission_id
        where (c.photo_path = objects.name or c.start_photo_path = objects.name)
          and public.is_group_member(m.group_id)
      )
      or exists (
        select 1
        from public.checkin_photos p
        join public.checkins c on c.id = p.checkin_id
        join public.missions m on m.id = c.mission_id
        where p.photo_path = objects.name and public.is_group_member(m.group_id)
      )
    )
  );
