-- =====================================================================
-- 004 벌칙 룰렛 (2026-12-01)
--   - 벌칙 목록: 그룹 멤버 누구나 추가·삭제
--   - 룰렛: 방장만 돌린다. 기간과 후보 방식(놓친 만큼 칸 / 가장 많이 놓친 사람만)을 고른다
--   - 사람과 벌칙은 서버가 무작위로 뽑는다 (화면 조작으로 결과를 바꿀 수 없게)
--   - 결과는 기록으로 남고, 놓친 사람이 없으면 "모두 성공" 으로 남는다
-- SQL Editor 에 붙여넣고 한 번 실행하세요.
-- =====================================================================

create table if not exists public.penalties (
  id          uuid primary key default gen_random_uuid(),
  group_id    uuid not null references public.groups(id) on delete cascade,
  title       text not null check (char_length(title) between 1 and 30),
  created_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now()
);

create table if not exists public.roulette_results (
  id             uuid primary key default gen_random_uuid(),
  group_id       uuid not null references public.groups(id) on delete cascade,
  period_start   date not null,
  period_end     date not null,
  mode           text not null check (mode in ('weighted', 'most')),
  loser_id       uuid references public.profiles(id) on delete set null,
  loser_name     text,              -- 탈퇴해도 기록이 남도록 이름을 같이 저장 (모두 성공이면 null)
  penalty_title  text,
  candidates     jsonb not null default '[]',   -- [{user_id, name, missed}]
  spun_by        uuid references public.profiles(id) on delete set null,
  created_at     timestamptz not null default now()
);

create index if not exists roulette_results_group_idx on public.roulette_results (group_id, created_at desc);

-- 기간 안에서 멤버별 놓친 날 수 (미션 시작일 이후, 어제까지만. 오늘은 아직 안 끝났으니 빼고 센다)
create or replace function public.missed_counts(p_group uuid, p_start date, p_end date)
returns table (user_id uuid, nickname text, missed int)
language plpgsql stable security definer set search_path = public as $$
declare v_today date := (now() at time zone 'Asia/Seoul')::date;
begin
  if not public.is_group_member(p_group) then raise exception '그룹 멤버만 볼 수 있어요'; end if;
  if p_start is null or p_end is null or p_start > p_end then raise exception '기간을 다시 골라 주세요'; end if;
  if p_end - p_start > 92 then raise exception '기간은 최대 3개월까지 고를 수 있어요'; end if;
  return query
  select m.user_id, p.nickname,
         (select count(*)::int
            from generate_series(greatest(p_start, (m.created_at at time zone 'Asia/Seoul')::date),
                                 least(p_end, v_today - 1), interval '1 day') as d
           where not exists (select 1 from checkins c
                              where c.mission_id = m.id and c.check_date = d::date and c.photo_path is not null))
  from missions m
  join group_members gm on gm.group_id = m.group_id and gm.user_id = m.user_id
  join profiles p on p.id = m.user_id
  where m.group_id = p_group
  order by gm.joined_at;
end $$;

-- 룰렛 돌리기 (방장만): 사람을 뽑고, 이어서 벌칙을 뽑아 기록한다
create or replace function public.spin_roulette(p_group uuid, p_start date, p_end date, p_mode text)
returns public.roulette_results
language plpgsql security definer set search_path = public as $$
declare
  v_cands jsonb;
  v_pool  jsonb := '[]';
  v_total int;
  v_max   int;
  v_pick  jsonb;
  v_r     int;
  v_acc   int := 0;
  v_item  jsonb;
  v_pen   text;
  r       public.roulette_results;
begin
  if not exists (select 1 from groups where id = p_group and owner_id = auth.uid()) then
    raise exception '룰렛은 방장만 돌릴 수 있어요';
  end if;
  if p_mode not in ('weighted', 'most') then raise exception '후보 방식을 골라 주세요'; end if;

  select coalesce(jsonb_agg(jsonb_build_object('user_id', user_id, 'name', nickname, 'missed', missed)), '[]')
    into v_cands from public.missed_counts(p_group, p_start, p_end);

  -- 후보: 놓친 사람만. "가장 많이 놓친 사람만" 이면 최댓값인 사람만 (동점이면 같은 확률)
  select max((c->>'missed')::int) into v_max from jsonb_array_elements(v_cands) c;
  if coalesce(v_max, 0) = 0 then
    insert into roulette_results (group_id, period_start, period_end, mode, candidates, spun_by)
    values (p_group, p_start, p_end, p_mode, v_cands, auth.uid()) returning * into r;
    return r;   -- 모두 성공
  end if;

  for v_item in select c from jsonb_array_elements(v_cands) c where (c->>'missed')::int > 0 loop
    if p_mode = 'most' then
      if (v_item->>'missed')::int = v_max then
        v_pool := v_pool || jsonb_build_array(v_item || jsonb_build_object('weight', 1));
      end if;
    else
      v_pool := v_pool || jsonb_build_array(v_item || jsonb_build_object('weight', (v_item->>'missed')::int));
    end if;
  end loop;

  if not exists (select 1 from penalties where group_id = p_group) then
    raise exception '벌칙을 먼저 하나 이상 등록해 주세요';
  end if;

  select sum((c->>'weight')::int) into v_total from jsonb_array_elements(v_pool) c;
  v_r := floor(random() * v_total)::int;
  for v_item in select c from jsonb_array_elements(v_pool) c loop
    v_acc := v_acc + (v_item->>'weight')::int;
    if v_r < v_acc then v_pick := v_item; exit; end if;
  end loop;

  select title into v_pen from penalties where group_id = p_group order by random() limit 1;

  insert into roulette_results (group_id, period_start, period_end, mode, loser_id, loser_name, penalty_title, candidates, spun_by)
  values (p_group, p_start, p_end, p_mode, (v_pick->>'user_id')::uuid, v_pick->>'name', v_pen, v_pool, auth.uid())
  returning * into r;
  return r;
end $$;

grant select, insert, delete on public.penalties to authenticated;
grant select on public.roulette_results to authenticated;
revoke execute on function public.missed_counts(uuid, date, date), public.spin_roulette(uuid, date, date, text) from public, anon;
grant execute on function public.missed_counts(uuid, date, date), public.spin_roulette(uuid, date, date, text) to authenticated;

alter table public.penalties enable row level security;
alter table public.roulette_results enable row level security;

drop policy if exists "그룹 벌칙 조회" on public.penalties;
create policy "그룹 벌칙 조회" on public.penalties for select to authenticated
  using (public.is_group_member(group_id));
drop policy if exists "벌칙 추가" on public.penalties;
create policy "벌칙 추가" on public.penalties for insert to authenticated
  with check (public.is_group_member(group_id) and created_by = auth.uid());
drop policy if exists "벌칙 삭제" on public.penalties;
create policy "벌칙 삭제" on public.penalties for delete to authenticated
  using (public.is_group_member(group_id));

-- 결과는 spin_roulette 함수만 기록한다 (조회만 허용)
drop policy if exists "그룹 룰렛 결과 조회" on public.roulette_results;
create policy "그룹 룰렛 결과 조회" on public.roulette_results for select to authenticated
  using (public.is_group_member(group_id));
