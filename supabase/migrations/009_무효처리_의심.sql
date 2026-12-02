-- =====================================================================
-- 009 방장의 인증 무효 처리 + 멤버의 "의심" 표시 (2026-12-03)
--   - 방장이 멤버의 "그날 전체" 를 무효 처리 → 놓친 날로 친다 (연속 기록 끊김, 룰렛 놓친 횟수에 포함)
--   - 사유는 적어도 되고 안 적어도 된다
--   - 오늘 포함 최근 7일 안의 날짜만 무효 처리·취소할 수 있다
--   - 사진은 지우지 않고, 누가 무효 처리했는지 모두 볼 수 있다
--   - 멤버 누구나(본인 제외) 최근 7일 안의 날에 "🤔 의심" 표시를 남길 수 있다. 무효 처리는 방장만
--   - 휴일인 날은 무효 처리할 수 없다
--   - 이미 돌린 벌칙 룰렛 결과는 바뀌지 않는다
-- SQL Editor 에 붙여넣고 한 번 실행하세요.
-- =====================================================================

create table if not exists public.day_rejections (
  group_id     uuid not null references public.groups(id) on delete cascade,
  user_id      uuid not null references public.profiles(id) on delete cascade,
  day          date not null,
  rejected_by  uuid references public.profiles(id) on delete set null,
  reason       text check (reason is null or char_length(reason) <= 100),
  created_at   timestamptz not null default now(),
  primary key (group_id, user_id, day)
);

create table if not exists public.day_flags (
  group_id    uuid not null references public.groups(id) on delete cascade,
  user_id     uuid not null references public.profiles(id) on delete cascade,   -- 의심받는 사람
  day         date not null,
  flagged_by  uuid not null references public.profiles(id) on delete cascade,   -- 의심 표시한 사람
  created_at  timestamptz not null default now(),
  primary key (group_id, user_id, day, flagged_by)
);

-- 무효 처리 (방장만, 최근 7일)
create or replace function public.reject_day(p_group uuid, p_user uuid, p_day date, p_reason text default null)
returns void language plpgsql security definer set search_path = public as $$
declare v_today date := (now() at time zone 'Asia/Seoul')::date;
begin
  if not exists (select 1 from groups where id = p_group and owner_id = auth.uid()) then
    raise exception '방장만 무효 처리할 수 있어요';
  end if;
  if not exists (select 1 from group_members where group_id = p_group and user_id = p_user) then
    raise exception '이 그룹의 멤버가 아니에요';
  end if;
  if p_day > v_today or p_day < v_today - 7 then
    raise exception '최근 7일 안의 날짜만 무효 처리할 수 있어요';
  end if;
  if exists (select 1 from holidays where group_id = p_group and user_id = p_user and holiday_date = p_day) then
    raise exception '휴일인 날은 무효 처리할 수 없어요';
  end if;
  insert into day_rejections (group_id, user_id, day, rejected_by, reason)
  values (p_group, p_user, p_day, auth.uid(), nullif(trim(coalesce(p_reason, '')), ''))
  on conflict (group_id, user_id, day)
  do update set rejected_by = excluded.rejected_by, reason = excluded.reason, created_at = now();
end $$;

-- 무효 취소 (방장만, 최근 7일)
create or replace function public.cancel_reject(p_group uuid, p_user uuid, p_day date)
returns void language plpgsql security definer set search_path = public as $$
declare v_today date := (now() at time zone 'Asia/Seoul')::date;
begin
  if not exists (select 1 from groups where id = p_group and owner_id = auth.uid()) then
    raise exception '방장만 무효를 취소할 수 있어요';
  end if;
  if p_day > v_today or p_day < v_today - 7 then
    raise exception '최근 7일 안의 날짜만 취소할 수 있어요';
  end if;
  delete from day_rejections where group_id = p_group and user_id = p_user and day = p_day;
end $$;

-- 의심 표시 누르기 / 다시 누르면 취소 (멤버, 본인 제외, 최근 7일)
create or replace function public.toggle_flag(p_group uuid, p_user uuid, p_day date)
returns void language plpgsql security definer set search_path = public as $$
declare v_today date := (now() at time zone 'Asia/Seoul')::date;
begin
  if not public.is_group_member(p_group) then raise exception '그룹 멤버만 쓸 수 있어요'; end if;
  if p_user = auth.uid() then raise exception '내 인증에는 의심 표시를 할 수 없어요'; end if;
  if p_day > v_today or p_day < v_today - 7 then
    raise exception '최근 7일 안의 날짜만 의심 표시를 할 수 있어요';
  end if;
  if exists (select 1 from day_flags where group_id = p_group and user_id = p_user and day = p_day and flagged_by = auth.uid()) then
    delete from day_flags where group_id = p_group and user_id = p_user and day = p_day and flagged_by = auth.uid();
  else
    insert into day_flags (group_id, user_id, day, flagged_by) values (p_group, p_user, p_day, auth.uid());
  end if;
end $$;

-- 놓친 날 수 (룰렛): 무효 처리된 날도 놓친 날로 센다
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
                            and (m.deleted_at is null or (m.deleted_at at time zone 'Asia/Seoul')::date > d::date))
             and (
               exists (select 1 from day_rejections r
                        where r.group_id = p_group and r.user_id = gm.user_id and r.day = d::date)
               or exists (select 1 from missions m
                           where m.group_id = p_group and m.user_id = gm.user_id
                             and (m.created_at at time zone 'Asia/Seoul')::date <= d::date
                             and (m.deleted_at is null or (m.deleted_at at time zone 'Asia/Seoul')::date > d::date)
                             and not exists (select 1 from checkins c
                                              where c.mission_id = m.id and c.check_date = d::date and c.photo_path is not null))
             ))
  from group_members gm
  join profiles p on p.id = gm.user_id
  where gm.group_id = p_group
    and exists (select 1 from missions m where m.group_id = p_group and m.user_id = gm.user_id)
  order by gm.joined_at;
end $$;

-- 그룹 나가기 / 내보내기: 무효·의심 기록도 함께 지운다
create or replace function public.leave_group(p_group uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_next uuid;
begin
  delete from missions where group_id = p_group and user_id = auth.uid();
  delete from holidays where group_id = p_group and user_id = auth.uid();
  delete from day_rejections where group_id = p_group and user_id = auth.uid();
  delete from day_flags where group_id = p_group and (user_id = auth.uid() or flagged_by = auth.uid());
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
  delete from day_rejections where group_id = p_group and user_id = p_user;
  delete from day_flags where group_id = p_group and (user_id = p_user or flagged_by = p_user);
  delete from group_members where group_id = p_group and user_id = p_user;
end $$;

-- ---------- 권한 ----------
grant select on public.day_rejections, public.day_flags to authenticated;
revoke execute on function public.reject_day(uuid, uuid, date, text), public.cancel_reject(uuid, uuid, date),
  public.toggle_flag(uuid, uuid, date) from public, anon;
grant execute on function public.reject_day(uuid, uuid, date, text), public.cancel_reject(uuid, uuid, date),
  public.toggle_flag(uuid, uuid, date) to authenticated;

alter table public.day_rejections enable row level security;
alter table public.day_flags enable row level security;

drop policy if exists "그룹 무효 기록 조회" on public.day_rejections;
create policy "그룹 무효 기록 조회" on public.day_rejections for select to authenticated
  using (public.is_group_member(group_id));
drop policy if exists "그룹 의심 표시 조회" on public.day_flags;
create policy "그룹 의심 표시 조회" on public.day_flags for select to authenticated
  using (public.is_group_member(group_id));
-- 무효·의심은 함수(reject_day, cancel_reject, toggle_flag)로만 바꾼다
