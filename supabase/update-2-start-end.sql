-- =====================================================================
-- 업데이트 2 (2026-12-01)
--   1) 인증 방식: 사진 1장(single) / 시작·끝 2장(start_end)
--      - 끝 사진은 시작하고 10분 뒤부터, 같은 날(KST 자정 전)에만 올릴 수 있다
--      - 시작만 하고 자정이 지나면 "시작만 함" 으로 남고 완료로 치지 않는다
--      - 인증 방식 변경도 주제 변경과 같이 한 달에 한 번
--   2) 그룹 나가기
--   3) 회원 탈퇴
-- 이미 schema.sql, security-update.sql 을 실행한 프로젝트에서 SQL Editor 에 붙여넣고 한 번 실행하세요.
-- =====================================================================

-- ---------- 1) 인증 방식 ----------
alter table public.missions
  add column if not exists photo_mode text not null default 'single';
alter table public.missions drop constraint if exists missions_photo_mode_check;
alter table public.missions
  add constraint missions_photo_mode_check check (photo_mode in ('single', 'start_end'));

alter table public.mission_topic_history add column if not exists photo_mode text;

alter table public.checkins alter column photo_path drop not null;          -- 시작만 한 상태 허용
alter table public.checkins add column if not exists start_photo_path text;  -- 시작 사진
alter table public.checkins add column if not exists started_at timestamptz;
alter table public.checkins add column if not exists completed_at timestamptz;
alter table public.checkins drop constraint if exists checkins_has_photo;
alter table public.checkins
  add constraint checkins_has_photo check (photo_path is not null or start_photo_path is not null);
-- 기존 인증은 모두 완료된 것으로
update public.checkins set completed_at = created_at where completed_at is null and photo_path is not null;

-- 인증 등록: 날짜·사용자는 서버가 정하고, 인증 방식에 맞는 사진인지 검사
create or replace function public.prepare_checkin()
returns trigger language plpgsql set search_path = public as $$
declare v_mode text;
begin
  new.user_id    := auth.uid();
  new.check_date := (now() at time zone 'Asia/Seoul')::date;
  select photo_mode into v_mode from missions where id = new.mission_id and user_id = auth.uid();
  if v_mode is null then
    raise exception '내 미션에만 인증할 수 있어요';
  end if;
  if v_mode = 'single' then
    if new.photo_path is null then raise exception '인증 사진은 필수예요'; end if;
    new.start_photo_path := null;
    new.started_at       := null;
    new.completed_at     := now();
  else
    if new.start_photo_path is null then raise exception '시작 사진이 필요해요'; end if;
    new.photo_path   := null;
    new.started_at   := now();
    new.completed_at := null;
  end if;
  return new;
end $$;

-- 끝 사진 올리기: 같은 날, 시작 후 10분 이상, 끝 사진과 메모만 바꿀 수 있다
create or replace function public.finish_checkin()
returns trigger language plpgsql set search_path = public as $$
begin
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
  new.completed_at     := now();
  return new;
end $$;

drop trigger if exists trg_finish_checkin on public.checkins;
create trigger trg_finish_checkin
before update on public.checkins
for each row execute function public.finish_checkin();

drop policy if exists "내 인증 완료하기" on public.checkins;
create policy "내 인증 완료하기" on public.checkins for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- 주제 또는 인증 방식 변경은 달력 기준 한 달에 한 번
create or replace function public.limit_topic_change()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.group_id := old.group_id;
  new.user_id  := old.user_id;
  if new.topic is distinct from old.topic or new.photo_mode is distinct from old.photo_mode then
    if old.topic_changed_at is not null
       and date_trunc('month', old.topic_changed_at at time zone 'Asia/Seoul')
         = date_trunc('month', now() at time zone 'Asia/Seoul') then
      raise exception '주제와 인증 방식은 한 달에 한 번만 바꿀 수 있어요';
    end if;
    insert into mission_topic_history (mission_id, topic, photo_mode) values (old.id, old.topic, old.photo_mode);
    new.topic_changed_at := now();
  else
    new.topic_changed_at := old.topic_changed_at;
  end if;
  return new;
end $$;

-- 시작 사진도 같은 그룹 사람만 볼 수 있게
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
    )
  );

-- ---------- 2) 그룹 나가기 ----------
-- 그 그룹의 내 미션과 인증 기록을 지우고 나간다. 마지막 사람이 나가면 그룹도 지운다.
create or replace function public.leave_group(p_group uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_next uuid;
begin
  delete from missions where group_id = p_group and user_id = auth.uid();
  delete from group_members where group_id = p_group and user_id = auth.uid();
  select user_id into v_next from group_members where group_id = p_group order by joined_at limit 1;
  if v_next is null then
    delete from groups where id = p_group;
  else
    update groups set owner_id = v_next where id = p_group and owner_id = auth.uid();
  end if;
end $$;

-- ---------- 3) 회원 탈퇴 ----------
-- 앱이 먼저 내 사진 파일을 지운 뒤 이 함수를 부른다.
-- 내가 만든 그룹은 다른 멤버에게 넘기거나(남은 사람이 있으면) 지운다.
-- 계정을 지우면 프로필·그룹 멤버·미션·인증 기록이 함께 지워진다 (on delete cascade).
create or replace function public.delete_my_account()
returns void language plpgsql security definer set search_path = public as $$
declare g record; v_next uuid;
begin
  if auth.uid() is null then raise exception '다시 로그인해 주세요'; end if;
  for g in select id from groups where owner_id = auth.uid() loop
    select user_id into v_next from group_members
      where group_id = g.id and user_id <> auth.uid() order by joined_at limit 1;
    if v_next is null then
      delete from groups where id = g.id;
    else
      update groups set owner_id = v_next where id = g.id;
    end if;
  end loop;
  delete from auth.users where id = auth.uid();
end $$;

revoke execute on function public.leave_group(uuid), public.delete_my_account() from public, anon;
grant execute on function public.leave_group(uuid), public.delete_my_account() to authenticated;
