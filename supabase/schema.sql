-- =====================================================================
-- 우리끼리 Supabase 스키마 (전체 최신본)
--
-- 새 Supabase 프로젝트를 만들 때는 이 파일 하나만 SQL Editor 에 통째로 붙여넣고 실행하면 된다.
-- 이미 쓰고 있는 프로젝트는 이 파일을 다시 실행하지 말고, migrations 폴더에서 아직 안 한 것만 실행한다.
--
-- 규칙
--   1) 하루 기준: 한국 시간(KST) 자정. 날짜와 시각은 서버가 정한다 (휴대폰 시계 무시)
--   2) 인증은 사진 필수, 미션당 하루 1회
--   3) 인증 방식: 사진 1장(single) / 시작·끝 2장(start_end)
--      - 끝 사진은 시작하고 10분 뒤부터, 같은 날(자정 전)에만
--      - 시작만 하고 자정이 지나면 "시작만 함" 으로 남고 완료로 치지 않는다
--   4) 미션 주제와 인증 방식 변경은 달력 기준 한 달에 1회
--   5) 그룹을 만든 사람이 방장. 방장만 멤버 내보내기·방장 넘기기 가능
--      방장이 나가거나 탈퇴하면 가장 먼저 들어온 멤버가 자동으로 방장
--   6) 같은 그룹 사람의 기록·닉네임·사진만 볼 수 있다
--
-- 목차
--   1. 테이블
--   2. 회원가입 시 프로필 자동 생성
--   3. 인증 규칙 (등록 / 끝 사진)
--   4. 미션 변경 규칙 (한 달에 한 번)
--   5. 그룹 함수 (만들기, 참여, 나가기, 방장)
--   6. 회원 탈퇴
--   7. API 접근 권한
--   8. RLS (행 단위 보안)
--   9. 사진 저장소
--  10. 벌칙 룰렛
--  11. 미션 여러 개 + 주간 휴일
--  12. 인증 방식은 언제든지 변경
--  13. 댓글 + 응원 이모지
--  14. 여러 장 인증 (식단 등)
--  15. 무효 처리 + 의심 표시
--  16. 메모 수정
-- =====================================================================


-- =====================================================================
-- 1. 테이블
-- =====================================================================
create table public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  nickname    text not null check (char_length(nickname) between 1 and 20),
  avatar_url  text,
  created_at  timestamptz not null default now()
);

create table public.groups (
  id           uuid primary key default gen_random_uuid(),
  name         text not null check (char_length(name) between 1 and 30),
  invite_code  text not null unique default upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)),
  owner_id     uuid not null references public.profiles(id),   -- 방장
  created_at   timestamptz not null default now()
);

create table public.group_members (
  group_id   uuid not null references public.groups(id) on delete cascade,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  joined_at  timestamptz not null default now(),
  primary key (group_id, user_id)
);

create table public.missions (
  id                uuid primary key default gen_random_uuid(),
  group_id          uuid not null references public.groups(id) on delete cascade,
  user_id           uuid not null references public.profiles(id) on delete cascade,
  topic             text not null check (char_length(topic) between 1 and 50),
  photo_mode        text not null default 'single'
                    constraint missions_photo_mode_check check (photo_mode in ('single', 'start_end')),
  topic_changed_at  timestamptz,               -- 마지막 주제·인증 방식 변경 시각 (처음 만들 땐 null)
  created_at        timestamptz not null default now(),
  unique (group_id, user_id)                   -- 그룹당 1인 1미션
);

create table public.checkins (
  id                uuid primary key default gen_random_uuid(),
  mission_id        uuid not null references public.missions(id) on delete cascade,
  user_id           uuid not null references public.profiles(id) on delete cascade,
  check_date        date not null default ((now() at time zone 'Asia/Seoul')::date),
  photo_path        text check (char_length(photo_path) > 0),   -- 사진 1장 / 끝 사진. null 이면 아직 완료 전
  start_photo_path  text,                                        -- 시작 사진 (시작·끝 2장일 때)
  started_at        timestamptz,
  completed_at      timestamptz,
  memo              text check (memo is null or char_length(memo) <= 100),
  created_at        timestamptz not null default now(),
  unique (mission_id, check_date),                                -- 하루 1회
  constraint checkins_has_photo check (photo_path is not null or start_photo_path is not null)
);

create index on public.checkins (mission_id, check_date desc);

create table public.mission_topic_history (
  id          bigint generated always as identity primary key,
  mission_id  uuid not null references public.missions(id) on delete cascade,
  topic       text not null,                   -- 바뀌기 전 주제
  photo_mode  text,                            -- 바뀌기 전 인증 방식
  until       timestamptz not null default now()
);


-- =====================================================================
-- 2. 회원가입 시 프로필 자동 생성
-- =====================================================================
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, nickname, avatar_url)
  values (
    new.id,
    coalesce(left(coalesce(new.raw_user_meta_data->>'name',
                           new.raw_user_meta_data->>'full_name',
                           new.raw_user_meta_data->>'nickname'), 20), '새 멤버'),
    new.raw_user_meta_data->>'avatar_url'
  );
  return new;
end $$;

create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_user();


-- =====================================================================
-- 3. 인증 규칙
-- =====================================================================
-- 인증 등록: 날짜·사용자는 서버가 정하고, 인증 방식에 맞는 사진인지 검사
create or replace function public.prepare_checkin()
returns trigger language plpgsql set search_path = public as $$
declare v_mode text;
begin
  new.user_id    := auth.uid();
  new.check_date := (now() at time zone 'Asia/Seoul')::date;   -- 지난 날짜 채우기 불가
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

create trigger trg_prepare_checkin
before insert on public.checkins
for each row execute function public.prepare_checkin();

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

create trigger trg_finish_checkin
before update on public.checkins
for each row execute function public.finish_checkin();


-- =====================================================================
-- 4. 미션 변경 규칙: 주제 또는 인증 방식 변경은 달력 기준 한 달에 한 번
-- =====================================================================
create or replace function public.limit_topic_change()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.group_id := old.group_id;   -- 소속/주인 변경 금지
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

create trigger trg_limit_topic_change
before update on public.missions
for each row execute function public.limit_topic_change();


-- =====================================================================
-- 5. 그룹 함수
-- =====================================================================
create or replace function public.is_group_member(gid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from group_members where group_id = gid and user_id = auth.uid());
$$;

-- 그룹 만들기: 만든 사람이 방장
create or replace function public.create_group(p_name text)
returns public.groups language plpgsql security definer set search_path = public as $$
declare g public.groups;
begin
  insert into groups (name, owner_id) values (p_name, auth.uid()) returning * into g;
  insert into group_members (group_id, user_id) values (g.id, auth.uid());
  return g;
end $$;

-- 초대코드로 참여
create or replace function public.join_group(p_code text)
returns public.groups language plpgsql security definer set search_path = public as $$
declare g public.groups;
begin
  select * into g from groups where invite_code = upper(trim(p_code));
  if g.id is null then
    raise exception '초대코드를 찾을 수 없어요';
  end if;
  insert into group_members (group_id, user_id) values (g.id, auth.uid())
  on conflict do nothing;
  return g;
end $$;

-- 그룹 나가기: 그 그룹의 내 미션과 인증 기록을 지우고 나간다.
-- 마지막 사람이면 그룹도 지우고, 방장이었으면 가장 먼저 들어온 멤버에게 넘긴다.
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

-- 방장이 멤버 내보내기: 그 멤버의 이 그룹 미션·인증 기록도 함께 지운다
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
  delete from group_members where group_id = p_group and user_id = p_user;
end $$;

-- 방장 넘기기
create or replace function public.transfer_owner(p_group uuid, p_user uuid)
returns public.groups language plpgsql security definer set search_path = public as $$
declare g public.groups;
begin
  if not exists (select 1 from groups where id = p_group and owner_id = auth.uid()) then
    raise exception '방장만 방장을 넘길 수 있어요';
  end if;
  if not exists (select 1 from group_members where group_id = p_group and user_id = p_user) then
    raise exception '이 그룹의 멤버에게만 넘길 수 있어요';
  end if;
  update groups set owner_id = p_user where id = p_group returning * into g;
  return g;
end $$;


-- =====================================================================
-- 6. 회원 탈퇴
-- =====================================================================
-- 앱이 먼저 내 사진 파일을 지운 뒤 이 함수를 부른다.
-- 내가 방장인 그룹은 다른 멤버에게 넘기거나(남은 사람이 있으면) 지운다.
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


-- =====================================================================
-- 7. API 접근 권한
-- =====================================================================
-- 프로젝트 생성 시 "Grant API access to new tables automatically" 를 끈 경우에도 동작하도록
-- 로그인 사용자에게 명시적으로 권한을 준다. 실제로 무엇을 보고 쓸 수 있는지는 아래 RLS 정책이 정한다.
grant usage on schema public to anon, authenticated;
grant select, insert, update on public.profiles, public.groups, public.group_members,
  public.missions, public.checkins, public.mission_topic_history to authenticated;
grant usage, select on all sequences in schema public to authenticated;

-- 함수는 로그인한 사람만 부를 수 있게
revoke execute on function
  public.create_group(text), public.join_group(text), public.is_group_member(uuid),
  public.leave_group(uuid), public.kick_member(uuid, uuid), public.transfer_owner(uuid, uuid),
  public.delete_my_account()
from public, anon;
grant execute on function
  public.create_group(text), public.join_group(text), public.is_group_member(uuid),
  public.leave_group(uuid), public.kick_member(uuid, uuid), public.transfer_owner(uuid, uuid),
  public.delete_my_account()
to authenticated;


-- =====================================================================
-- 8. RLS (행 단위 보안)
-- =====================================================================
alter table public.profiles              enable row level security;
alter table public.groups                enable row level security;
alter table public.group_members         enable row level security;
alter table public.missions              enable row level security;
alter table public.checkins              enable row level security;
alter table public.mission_topic_history enable row level security;

-- 프로필(닉네임): 나와 같은 그룹 사람 것만
create policy "같은 그룹 프로필만 조회" on public.profiles for select to authenticated
  using (
    id = auth.uid()
    or exists (
      select 1
      from public.group_members a
      join public.group_members b on a.group_id = b.group_id
      where a.user_id = auth.uid() and b.user_id = profiles.id
    )
  );
create policy "내 프로필 수정" on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- 그룹, 멤버: 내가 속한 그룹만 (만들기·참여·나가기·방장 변경은 함수로만)
create policy "내 그룹 조회" on public.groups for select to authenticated
  using (public.is_group_member(id));
create policy "그룹 멤버 조회" on public.group_members for select to authenticated
  using (public.is_group_member(group_id));

-- 미션
create policy "그룹 미션 조회" on public.missions for select to authenticated
  using (public.is_group_member(group_id));
create policy "내 미션 만들기" on public.missions for insert to authenticated
  with check (user_id = auth.uid() and public.is_group_member(group_id));
create policy "내 미션 수정" on public.missions for update to authenticated
  using (user_id = auth.uid());

-- 지난 주제 (트리거만 기록하므로 조회만)
create policy "지난 주제 조회" on public.mission_topic_history for select to authenticated
  using (exists (select 1 from public.missions m
                 where m.id = mission_id and public.is_group_member(m.group_id)));

-- 인증 (삭제 정책 없음 → 삭제 불가. 수정은 끝 사진 올리기만, 트리거가 검사)
create policy "그룹 인증 조회" on public.checkins for select to authenticated
  using (exists (select 1 from public.missions m
                 where m.id = mission_id and public.is_group_member(m.group_id)));
create policy "내 인증 등록" on public.checkins for insert to authenticated
  with check (user_id = auth.uid());
create policy "내 인증 완료하기" on public.checkins for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());


-- =====================================================================
-- 9. 사진 저장소
-- =====================================================================
-- 경로 규칙: checkin-photos/{user_id}/{yyyy-mm-dd}-{종류}-{난수}.jpg
insert into storage.buckets (id, name, public) values ('checkin-photos', 'checkin-photos', false)
on conflict do nothing;

create policy "내 폴더에 사진 업로드" on storage.objects for insert to authenticated
  with check (bucket_id = 'checkin-photos' and (storage.foldername(name))[1] = auth.uid()::text);

-- 내 사진과 같은 그룹 사람의 인증 사진(시작·끝 포함)만 볼 수 있다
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

-- 인증 등록이 실패했을 때, 회원 탈퇴할 때 내 사진을 지우기 위한 정책
create policy "내 사진 삭제" on storage.objects for delete to authenticated
  using (bucket_id = 'checkin-photos' and (storage.foldername(name))[1] = auth.uid()::text);


-- =====================================================================
-- 10. 벌칙 룰렛
--   벌칙 목록은 멤버 누구나, 룰렛은 방장만. 사람과 벌칙은 서버가 무작위로 뽑는다.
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


-- =====================================================================
-- 11. 미션 여러 개(최대 3개, 지워도 기록은 남김) + 주간 휴일
--   위에서 만든 함수 몇 개를 이 버전으로 덮어쓴다 (create or replace)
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


-- =====================================================================
-- 12. 인증 방식은 언제든지 변경 (한 달에 한 번 제한은 주제만)
-- =====================================================================

create or replace function public.limit_topic_change()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.group_id   := old.group_id;
  new.user_id    := old.user_id;
  new.created_at := old.created_at;
  if current_setting('app.deleting_mission', true) is distinct from 'on' then
    new.deleted_at := old.deleted_at;
  end if;

  if (new.topic is distinct from old.topic or new.photo_mode is distinct from old.photo_mode)
     and old.deleted_at is not null then
    raise exception '지운 미션은 바꿀 수 없어요';
  end if;

  -- 인증 방식: 언제든지. 진행 중인 인증이 있을 때만 막는다
  if new.photo_mode is distinct from old.photo_mode then
    if exists (select 1 from checkins
                where mission_id = old.id
                  and check_date = (now() at time zone 'Asia/Seoul')::date
                  and photo_path is null) then
      raise exception '진행 중인 인증이 있어요. 끝 사진을 올린 뒤에 인증 방식을 바꿔 주세요';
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
  return new;
end $$;


-- =====================================================================
-- 13. 인증 사진 댓글 + 응원 이모지
-- =====================================================================

create table if not exists public.comments (
  id          uuid primary key default gen_random_uuid(),
  checkin_id  uuid not null references public.checkins(id) on delete cascade,
  user_id     uuid not null references public.profiles(id) on delete cascade,
  body        text not null check (char_length(trim(body)) between 1 and 200),
  created_at  timestamptz not null default now()
);
create index if not exists comments_checkin_idx on public.comments (checkin_id, created_at);

create table if not exists public.reactions (
  checkin_id  uuid not null references public.checkins(id) on delete cascade,
  user_id     uuid not null references public.profiles(id) on delete cascade,
  emoji       text not null check (emoji in ('❤️', '👏', '🔥', '💪')),
  created_at  timestamptz not null default now(),
  primary key (checkin_id, user_id, emoji)
);

-- 그 인증 사진을 볼 수 있는 사람인지 (= 같은 그룹 멤버)
create or replace function public.can_see_checkin(p_checkin uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from checkins c join missions m on m.id = c.mission_id
     where c.id = p_checkin and public.is_group_member(m.group_id)
  );
$$;

-- 댓글 쓴 사람과 시각은 서버가 정한다
create or replace function public.prepare_comment()
returns trigger language plpgsql set search_path = public as $$
begin
  new.user_id    := auth.uid();
  new.created_at := now();
  new.body       := trim(new.body);
  return new;
end $$;

drop trigger if exists trg_prepare_comment on public.comments;
create trigger trg_prepare_comment
before insert on public.comments
for each row execute function public.prepare_comment();

grant select, insert, delete on public.comments, public.reactions to authenticated;
revoke execute on function public.can_see_checkin(uuid) from public, anon;
grant execute on function public.can_see_checkin(uuid) to authenticated;

alter table public.comments enable row level security;
alter table public.reactions enable row level security;

drop policy if exists "그룹 댓글 조회" on public.comments;
create policy "그룹 댓글 조회" on public.comments for select to authenticated
  using (public.can_see_checkin(checkin_id));
drop policy if exists "댓글 쓰기" on public.comments;
create policy "댓글 쓰기" on public.comments for insert to authenticated
  with check (user_id = auth.uid() and public.can_see_checkin(checkin_id));
drop policy if exists "댓글 지우기" on public.comments;
create policy "댓글 지우기" on public.comments for delete to authenticated
  using (user_id = auth.uid()
         or exists (select 1 from public.checkins c where c.id = checkin_id and c.user_id = auth.uid()));

drop policy if exists "그룹 응원 조회" on public.reactions;
create policy "그룹 응원 조회" on public.reactions for select to authenticated
  using (public.can_see_checkin(checkin_id));
drop policy if exists "응원 누르기" on public.reactions;
create policy "응원 누르기" on public.reactions for insert to authenticated
  with check (user_id = auth.uid() and public.can_see_checkin(checkin_id));
drop policy if exists "응원 취소" on public.reactions;
create policy "응원 취소" on public.reactions for delete to authenticated
  using (user_id = auth.uid());


-- =====================================================================
-- 14. 여러 장 인증 (식단 등): 하루 최대 4장, 최소 장수는 미션마다, 사진별 메모, 그날 수정 가능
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


-- =====================================================================
-- 15. 방장의 인증 무효 처리(그날 전체, 최근 7일) + 멤버의 의심 표시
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


-- =====================================================================
-- 16. 내 인증 메모는 언제든지 고칠 수 있게
-- =====================================================================

create or replace function public.update_checkin_memo(p_checkin uuid, p_memo text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from checkins where id = p_checkin and user_id = auth.uid()) then
    raise exception '내 인증의 메모만 고칠 수 있어요';
  end if;
  if p_memo is not null and char_length(p_memo) > 100 then
    raise exception '메모는 100자 이하로 해 주세요';
  end if;
  -- 끝 사진 규칙 트리거(finish_checkin)를 건너뛰고 메모만 바꾼다
  perform set_config('app.refreshing_checkin', 'on', true);
  update checkins set memo = nullif(trim(coalesce(p_memo, '')), '') where id = p_checkin;
  perform set_config('app.refreshing_checkin', 'off', true);
end $$;

revoke execute on function public.update_checkin_memo(uuid, text) from public, anon;
grant execute on function public.update_checkin_memo(uuid, text) to authenticated;

-- =====================================================================
-- 17. 트리거 전용 함수는 밖에서 부를 수 없게
-- =====================================================================
-- 트리거로만 쓰는 security definer 함수를 /rest/v1/rpc 로 부르지 못하게 막는다 (앱 동작은 그대로)
revoke execute on function
  public.handle_new_user(),
  public.limit_topic_change(),
  public.limit_mission_count(),
  public.check_checkin_photo(),
  public.after_checkin_photo()
from public, anon, authenticated;

-- Supabase가 만든 rls_auto_enable 함수가 있으면 같이 정리
do $$
begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname = 'rls_auto_enable') then
    execute 'revoke execute on function public.rls_auto_enable() from public, anon, authenticated';
  end if;
end $$;

-- =====================================================================
-- 18. 알림: 앱 안 알림 목록 + 휴대폰 푸시
--   친구 미션 시작 / 친구 인증 완료 / 내 사진에 댓글 → notifications 에 쌓이고
--   Edge Function send-push(supabase/functions/send-push)가 휴대폰으로 보낸다.
--   새 프로젝트라면 아래 function_url 의 프로젝트 ID 를 바꾸고, send-push 를 배포하세요 (verify_jwt 끔).
-- =====================================================================create extension if not exists pg_net with schema extensions;   -- 알림 보낼 때 send-push 호출 (함수는 net 스키마)
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- ---------- 알림 목록 ----------
create table if not exists public.notifications (
  id          uuid primary key default gen_random_uuid(),
  group_id    uuid not null references public.groups(id) on delete cascade,
  recipient   uuid not null references public.profiles(id) on delete cascade,
  actor       uuid references public.profiles(id) on delete cascade,
  kind        text not null check (kind in ('start', 'done', 'comment')),
  checkin_id  uuid references public.checkins(id) on delete cascade,
  body        text not null,
  created_at  timestamptz not null default now(),
  read_at     timestamptz,
  pushed_at   timestamptz
);
create index if not exists notifications_recipient_idx on public.notifications (recipient, group_id, created_at desc);
create index if not exists notifications_pending_idx on public.notifications (created_at) where pushed_at is null;

-- ---------- 푸시 받을 기기 (기기마다 한 줄, 알림 종류 스위치도 기기마다) ----------
create table if not exists public.push_subscriptions (
  endpoint      text primary key,
  user_id       uuid not null references public.profiles(id) on delete cascade,
  p256dh        text not null,
  auth          text not null,
  want_start    boolean not null default true,
  want_done     boolean not null default true,
  want_comment  boolean not null default true,
  updated_at    timestamptz not null default now()
);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions (user_id);

-- ---------- 푸시 설정 (API로 보이지 않는 private 스키마) ----------
create table if not exists private.push_config (
  id            int primary key default 1 check (id = 1),
  function_url  text,
  vapid         jsonb,      -- send-push 가 처음 실행될 때 채운다 (비밀 키 포함)
  public_key    text
);
insert into private.push_config (id, function_url)
values (1, 'https://bymclwoscnclfxupuqjr.supabase.co/functions/v1/send-push')   -- 다른 프로젝트면 주소를 바꾸세요
on conflict (id) do update set function_url = excluded.function_url;

-- ---------- 권한과 RLS ----------
grant select on public.notifications to authenticated;
grant select on public.push_subscriptions to authenticated;
alter table public.notifications enable row level security;
alter table public.push_subscriptions enable row level security;

drop policy if exists "내 알림 조회" on public.notifications;
create policy "내 알림 조회" on public.notifications for select to authenticated
  using (recipient = auth.uid());
drop policy if exists "내 기기 조회" on public.push_subscriptions;
create policy "내 기기 조회" on public.push_subscriptions for select to authenticated
  using (user_id = auth.uid());

-- ---------- 알림 만들기: 인증 시작·완료 ----------
create or replace function public.notify_checkin()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_kind text; v_group uuid; v_topic text; v_name text;
begin
  if tg_op = 'INSERT' then
    if new.photo_path is not null then v_kind := 'done';
    elsif new.start_photo_path is not null then v_kind := 'start';
    else return null;                       -- 여러 장 인증의 빈 줄
    end if;
  elsif old.photo_path is null and new.photo_path is not null then
    v_kind := 'done';
  else
    return null;                            -- 메모 수정 등
  end if;
  -- 여러 장 인증에서 사진을 지웠다 다시 채워도 한 번만 알린다
  if exists (select 1 from notifications where checkin_id = new.id and kind = v_kind) then
    return null;
  end if;
  select group_id, topic into v_group, v_topic from missions where id = new.mission_id;
  select nickname into v_name from profiles where id = new.user_id;
  insert into notifications (group_id, recipient, actor, kind, checkin_id, body)
  select v_group, gm.user_id, new.user_id, v_kind, new.id,
         case v_kind
           when 'start' then format('%s님이 ''%s''을(를) 시작했어요 🏃', v_name, v_topic)
           else format('%s님이 ''%s'' 인증을 완료했어요 ✅', v_name, v_topic)
         end
    from group_members gm
   where gm.group_id = v_group and gm.user_id <> new.user_id;
  return null;
end $$;

drop trigger if exists trg_notify_checkin on public.checkins;
create trigger trg_notify_checkin
after insert or update of photo_path on public.checkins
for each row execute function public.notify_checkin();

-- ---------- 알림 만들기: 내 사진에 댓글 ----------
create or replace function public.notify_comment()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_owner uuid; v_group uuid; v_topic text; v_name text;
begin
  select c.user_id, m.group_id, m.topic into v_owner, v_group, v_topic
    from checkins c join missions m on m.id = c.mission_id where c.id = new.checkin_id;
  if v_owner is null or v_owner = new.user_id then return null; end if;
  select nickname into v_name from profiles where id = new.user_id;
  insert into notifications (group_id, recipient, actor, kind, checkin_id, body)
  values (v_group, v_owner, new.user_id, 'comment', new.checkin_id,
          format('%s님이 내 ''%s'' 사진에 댓글: %s', v_name, v_topic,
                 case when char_length(new.body) > 40 then left(new.body, 40) || '…' else new.body end));
  return null;
end $$;

drop trigger if exists trg_notify_comment on public.comments;
create trigger trg_notify_comment
after insert on public.comments
for each row execute function public.notify_comment();

-- ---------- 알림이 생기면 send-push 를 부른다 (커밋된 뒤 pg_net 이 보냄) ----------
create or replace function public.kick_push()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_url text;
begin
  select function_url into v_url from private.push_config where id = 1;
  if v_url is not null then
    perform net.http_post(url := v_url, body := '{}'::jsonb,
                          headers := '{"Content-Type": "application/json"}'::jsonb);
  end if;
  return null;
exception when others then
  return null;   -- 푸시가 안 돼도 인증·댓글은 그대로 저장
end $$;

drop trigger if exists trg_kick_push on public.notifications;
create trigger trg_kick_push
after insert on public.notifications
for each statement execute function public.kick_push();

-- ---------- 앱에서 부르는 함수 ----------
-- 알림 읽음 표시 (이 그룹의 내 알림 전부)
create or replace function public.mark_notifications_read(p_group uuid)
returns void language sql security definer set search_path = public as $$
  update notifications set read_at = now()
   where recipient = auth.uid() and group_id = p_group and read_at is null;
$$;

-- 이 기기로 푸시 받기 (같은 기기에서 다른 계정으로 바꾸면 그 계정으로 옮겨진다)
create or replace function public.save_push_subscription(
  p_endpoint text, p_p256dh text, p_auth text,
  p_start boolean default true, p_done boolean default true, p_comment boolean default true)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception '로그인이 필요해요'; end if;
  if p_endpoint !~ '^https://' or char_length(p_endpoint) > 1000 then raise exception '알림 주소가 올바르지 않아요'; end if;
  insert into push_subscriptions (endpoint, user_id, p256dh, auth, want_start, want_done, want_comment, updated_at)
  values (p_endpoint, auth.uid(), p_p256dh, p_auth, p_start, p_done, p_comment, now())
  on conflict (endpoint) do update
    set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
        want_start = excluded.want_start, want_done = excluded.want_done,
        want_comment = excluded.want_comment, updated_at = now();
end $$;

-- 이 기기 푸시 끄기
create or replace function public.delete_push_subscription(p_endpoint text)
returns void language sql security definer set search_path = public as $$
  delete from push_subscriptions where endpoint = p_endpoint and user_id = auth.uid();
$$;

revoke execute on function public.mark_notifications_read(uuid),
  public.save_push_subscription(text, text, text, boolean, boolean, boolean),
  public.delete_push_subscription(text)
from public, anon;
grant execute on function public.mark_notifications_read(uuid),
  public.save_push_subscription(text, text, text, boolean, boolean, boolean),
  public.delete_push_subscription(text)
to authenticated;

-- ---------- send-push(Edge Function, service_role)만 부르는 함수 ----------
create or replace function public.push_get_vapid()
returns jsonb language sql security definer set search_path = public as $$
  select vapid from private.push_config where id = 1;
$$;

-- 처음 한 번만 저장 (동시에 두 번 실행돼도 먼저 저장된 키를 돌려준다)
create or replace function public.push_save_vapid(p_vapid jsonb, p_public text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v jsonb;
begin
  insert into private.push_config (id) values (1) on conflict (id) do nothing;
  update private.push_config set vapid = p_vapid, public_key = p_public where id = 1 and vapid is null;
  select vapid into v from private.push_config where id = 1;
  return v;
end $$;

-- 아직 안 보낸 알림을 가져가면서 보냄 표시 (30분 지난 알림은 푸시하지 않음, 30일 지난 알림은 정리)
create or replace function public.push_claim()
returns table (id uuid, kind text, body text, group_id uuid, endpoint text, p256dh text, auth text)
language plpgsql security definer set search_path = public as $$
begin
  delete from notifications n where n.created_at < now() - interval '30 days';
  return query
  with claimed as (
    update notifications n set pushed_at = now()
     where n.pushed_at is null
     returning n.id, n.kind, n.body, n.group_id, n.recipient, n.created_at
  )
  select c.id, c.kind, c.body, c.group_id, s.endpoint, s.p256dh, s.auth
    from claimed c
    join push_subscriptions s on s.user_id = c.recipient
   where c.created_at > now() - interval '30 minutes'
     and case c.kind when 'start' then s.want_start when 'done' then s.want_done else s.want_comment end;
end $$;

create or replace function public.push_drop(p_endpoint text)
returns void language sql security definer set search_path = public as $$
  delete from push_subscriptions where endpoint = p_endpoint;
$$;

revoke execute on function public.push_get_vapid(), public.push_save_vapid(jsonb, text),
  public.push_claim(), public.push_drop(text)
from public, anon, authenticated;
grant execute on function public.push_get_vapid(), public.push_save_vapid(jsonb, text),
  public.push_claim(), public.push_drop(text)
to service_role;

-- 트리거 전용 함수는 밖에서 부를 수 없게
revoke execute on function public.notify_checkin(), public.notify_comment(), public.kick_push()
from public, anon, authenticated;

-- =====================================================================
-- 19. 제주 여행방: 미션 그룹과 따로, 초대코드로 참여 (015에서 그룹 기준 → 여행방 기준으로 바꿈)
--   trips 여행방 / trip_members 들어온 사람 + 여행 이름·도착·떠남 / trip_picks 가고 싶은 곳(must·good·maybe)
--   trip_events 숙소·고정 일정(누가 가는지) / trip_messages 채팅 (일정이 바뀌면 안내 줄 자동)
--   장소 목록은 앱 파일 src/data/jeju_places.json. 시각은 제주 현지 시각 그대로(timestamp)
-- =====================================================================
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

-- 여행방 나가기: 내 고르기는 지우고, 일정·채팅은 남긴다. 모두 나가도 방은 남는다 (방장은 다음 사람, 없으면 비움)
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
revoke execute on function public.leave_trip(uuid),
  public.is_trip_member(uuid)
from public, anon;
grant execute on function public.leave_trip(uuid),
  public.is_trip_member(uuid)
to authenticated;
revoke execute on function public.check_trip_event(), public.trip_event_message(), public.trip_member_message(),
  public.trip_display_name(uuid, uuid)
from public, anon, authenticated;

-- 채팅 새 메시지를 바로 받기 (Realtime). 표를 새로 만들었으니 다시 등록
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'trip_messages') then
    alter publication supabase_realtime add table public.trip_messages;
  end if;
end $$;

-- 여행방 만들기 · 초대코드로 참여 · 방장 기능 (017). 만든 사람이 방장, 방장이 없는 방에 처음 들어온 사람이 방장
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

-- 고정 여행방 하나 (016). 초대코드는 DB가 임의로 정한다
insert into public.trips (name, owner_id)
select '🍊 제주 여행', null
where not exists (select 1 from public.trips where name = '🍊 제주 여행');

-- =====================================================================
-- 20. 새로 만드는 여행방은 (018) 우리나라 어디든 (전국 지도 + 직접 추가한 장소 + 정한 날짜)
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
