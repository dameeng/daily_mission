-- =====================================================================
-- 005 미션 여러 개 + 주간 휴일 (2026-12-02)
--   미션
--   - 한 그룹에서 한 사람이 미션을 최대 3개까지 (지운 미션은 제외하고 셈)
--   - 하루 완료 = 그날 해야 하는 미션을 전부 완료
--   - 미션 삭제는 "지운 날짜" 만 기록 (deleted_at). 지난 인증 기록은 남는다
--   - 주제·인증 방식 변경은 미션마다 한 달에 한 번 (기존 트리거 그대로)
--   - 새로 추가한 미션은 추가한 날부터 집계
--   휴일
--   - 사람 기준 하루 통째로, 한 주(월~일)에 한 번
--   - 당일에만 쓸 수 있고 당일에는 취소 가능. 지난 날짜에는 못 씀
--   - 그날 인증(시작 사진 포함)을 하나라도 했으면 못 씀, 휴일인 날에는 인증 못 함
--   - 휴일은 놓친 날로 치지 않고 연속 기록도 끊기지 않는다
-- SQL Editor 에 붙여넣고 한 번 실행하세요.
-- =====================================================================

-- ---------- 미션 여러 개 ----------
alter table public.missions drop constraint if exists missions_group_id_user_id_key;
alter table public.missions add column if not exists deleted_at timestamptz;
create index if not exists missions_group_user_idx on public.missions (group_id, user_id);

-- 새 미션은 최대 3개 (지운 미션 제외)
create or replace function public.limit_mission_count()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (select count(*) from missions
       where group_id = new.group_id and user_id = new.user_id and deleted_at is null) >= 3 then
    raise exception '미션은 최대 3개까지 만들 수 있어요';
  end if;
  new.deleted_at := null;
  new.created_at := now();   -- 집계 시작일은 서버 시각으로
  return new;
end $$;

drop trigger if exists trg_limit_mission_count on public.missions;
create trigger trg_limit_mission_count
before insert on public.missions
for each row execute function public.limit_mission_count();

-- 미션 변경 규칙: 지운 미션은 못 바꾸고, 지운 날짜는 delete_mission 함수로만 정한다
create or replace function public.limit_topic_change()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.group_id   := old.group_id;
  new.user_id    := old.user_id;
  new.created_at := old.created_at;
  if current_setting('app.deleting_mission', true) is distinct from 'on' then
    new.deleted_at := old.deleted_at;
  end if;
  if new.topic is distinct from old.topic or new.photo_mode is distinct from old.photo_mode then
    if old.deleted_at is not null then
      raise exception '지운 미션은 바꿀 수 없어요';
    end if;
    if old.topic_changed_at is not null
       and date_trunc('month', old.topic_changed_at at time zone 'Asia/Seoul')
         = date_trunc('month', now() at time zone 'Asia/Seoul') then
      raise exception '이 미션은 이번 달에 이미 바꿨어요. 다음 달부터 다시 바꿀 수 있어요';
    end if;
    insert into mission_topic_history (mission_id, topic, photo_mode) values (old.id, old.topic, old.photo_mode);
    new.topic_changed_at := now();
  else
    new.topic_changed_at := old.topic_changed_at;
  end if;
  return new;
end $$;

-- 미션 지우기: 기록은 남기고 지운 시각만 적는다. 지운 날부터는 집계하지 않는다
create or replace function public.delete_mission(p_mission uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from missions where id = p_mission and user_id = auth.uid() and deleted_at is null) then
    raise exception '내 미션만 지울 수 있어요';
  end if;
  perform set_config('app.deleting_mission', 'on', true);
  update missions set deleted_at = now() where id = p_mission;
  perform set_config('app.deleting_mission', 'off', true);
end $$;

-- ---------- 휴일 ----------
create table if not exists public.holidays (
  group_id      uuid not null references public.groups(id) on delete cascade,
  user_id       uuid not null references public.profiles(id) on delete cascade,
  holiday_date  date not null,
  created_at    timestamptz not null default now(),
  primary key (group_id, user_id, holiday_date)
);

-- 오늘을 휴일로 쓰기
create or replace function public.use_holiday(p_group uuid)
returns date language plpgsql security definer set search_path = public as $$
declare v_today date := (now() at time zone 'Asia/Seoul')::date;
begin
  if not public.is_group_member(p_group) then raise exception '그룹 멤버만 쓸 수 있어요'; end if;
  if not exists (select 1 from missions where group_id = p_group and user_id = auth.uid() and deleted_at is null) then
    raise exception '미션이 있어야 휴일을 쓸 수 있어요';
  end if;
  if exists (select 1 from holidays where group_id = p_group and user_id = auth.uid() and holiday_date = v_today) then
    raise exception '오늘은 이미 휴일이에요';
  end if;
  if exists (select 1 from checkins c join missions m on m.id = c.mission_id
              where m.group_id = p_group and m.user_id = auth.uid() and c.check_date = v_today) then
    raise exception '오늘 이미 인증해서 휴일을 쓸 수 없어요';
  end if;
  if exists (select 1 from holidays where group_id = p_group and user_id = auth.uid()
              and date_trunc('week', holiday_date) = date_trunc('week', v_today)) then
    raise exception '이번 주(월~일)에는 이미 휴일을 썼어요';
  end if;
  insert into holidays (group_id, user_id, holiday_date) values (p_group, auth.uid(), v_today);
  return v_today;
end $$;

-- 오늘 쓴 휴일 취소 (지난 휴일은 취소 불가)
create or replace function public.cancel_holiday(p_group uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  delete from holidays
   where group_id = p_group and user_id = auth.uid()
     and holiday_date = (now() at time zone 'Asia/Seoul')::date;
  if not found then raise exception '오늘 쓴 휴일이 없어요'; end if;
end $$;

-- ---------- 인증 등록: 지운 미션, 휴일인 날 막기 ----------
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

-- ---------- 놓친 날 수 (룰렛): 하루 단위 ----------
-- 그날 해야 했던 미션(그날 이전에 만들고 그날 이후에 지운 것)이 하나라도 완료가 아니면 놓친 날.
-- 휴일은 빼고, 오늘은 아직 안 끝났으니 어제까지 센다.
create or replace function public.missed_counts(p_group uuid, p_start date, p_end date)
returns table (user_id uuid, nickname text, missed int)
language plpgsql stable security definer set search_path = public as $$
declare v_today date := (now() at time zone 'Asia/Seoul')::date;
begin
  if not public.is_group_member(p_group) then raise exception '그룹 멤버만 볼 수 있어요'; end if;
  if p_start is null or p_end is null or p_start > p_end then raise exception '기간을 다시 골라 주세요'; end if;
  if p_end - p_start > 92 then raise exception '기간은 최대 3개월까지 고를 수 있어요'; end if;
  return query
  select gm.user_id, p.nickname,
         (select count(*)::int
            from generate_series(p_start, least(p_end, v_today - 1), interval '1 day') as d
           where not exists (select 1 from holidays h
                              where h.group_id = p_group and h.user_id = gm.user_id and h.holiday_date = d::date)
             and exists (select 1 from missions m
                          where m.group_id = p_group and m.user_id = gm.user_id
                            and (m.created_at at time zone 'Asia/Seoul')::date <= d::date
                            and (m.deleted_at is null or (m.deleted_at at time zone 'Asia/Seoul')::date > d::date)
                            and not exists (select 1 from checkins c
                                             where c.mission_id = m.id and c.check_date = d::date and c.photo_path is not null)))
  from group_members gm
  join profiles p on p.id = gm.user_id
  where gm.group_id = p_group
    and exists (select 1 from missions m where m.group_id = p_group and m.user_id = gm.user_id)
  order by gm.joined_at;
end $$;

-- ---------- 그룹 나가기 / 내보내기: 휴일 기록도 함께 지운다 ----------
create or replace function public.leave_group(p_group uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_next uuid;
begin
  delete from missions where group_id = p_group and user_id = auth.uid();
  delete from holidays where group_id = p_group and user_id = auth.uid();
  delete from group_members where group_id = p_group and user_id = auth.uid();
  select user_id into v_next from group_members where group_id = p_group order by joined_at limit 1;
  if v_next is null then
    delete from groups where id = p_group;
  else
    update groups set owner_id = v_next where id = p_group and owner_id = auth.uid();
  end if;
end $$;

create or replace function public.kick_member(p_group uuid, p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from groups where id = p_group and owner_id = auth.uid()) then
    raise exception '방장만 멤버를 내보낼 수 있어요';
  end if;
  if p_user = auth.uid() then
    raise exception '나 자신은 내보낼 수 없어요. 그룹 나가기를 이용해 주세요';
  end if;
  if not exists (select 1 from group_members where group_id = p_group and user_id = p_user) then
    raise exception '이 그룹의 멤버가 아니에요';
  end if;
  delete from missions where group_id = p_group and user_id = p_user;
  delete from holidays where group_id = p_group and user_id = p_user;
  delete from group_members where group_id = p_group and user_id = p_user;
end $$;

-- ---------- 권한 ----------
grant select on public.holidays to authenticated;
revoke execute on function public.delete_mission(uuid), public.use_holiday(uuid), public.cancel_holiday(uuid) from public, anon;
grant execute on function public.delete_mission(uuid), public.use_holiday(uuid), public.cancel_holiday(uuid) to authenticated;

alter table public.holidays enable row level security;
drop policy if exists "그룹 휴일 조회" on public.holidays;
create policy "그룹 휴일 조회" on public.holidays for select to authenticated
  using (public.is_group_member(group_id));
-- 휴일은 use_holiday / cancel_holiday 함수로만 바꾼다 (insert/update/delete 정책 없음)
