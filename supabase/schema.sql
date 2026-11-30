-- =====================================================================
-- 데일리미션 Supabase 스키마
-- Supabase 대시보드 > SQL Editor 에 통째로 붙여넣고 실행하세요.
-- 새 프로젝트라면 이어서 update-2-start-end.sql 도 실행하세요.
--
-- 규칙
--   1) 하루 기준: 한국 시간(KST) 자정. 날짜는 서버가 정한다 (클라이언트 시계 무시)
--   2) 인증은 사진 필수, 미션당 하루 1회
--   3) 미션 주제 변경은 달력 기준 한 달에 1회 (예: 11월 1회, 12월 1회)
-- =====================================================================

-- ---------- 테이블 ----------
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
  owner_id     uuid not null references public.profiles(id),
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
  topic_changed_at  timestamptz,               -- 마지막 주제 변경 시각 (처음 만들 땐 null)
  created_at        timestamptz not null default now(),
  unique (group_id, user_id)                   -- 그룹당 1인 1미션
);

create table public.checkins (
  id          uuid primary key default gen_random_uuid(),
  mission_id  uuid not null references public.missions(id) on delete cascade,
  user_id     uuid not null references public.profiles(id) on delete cascade,
  check_date  date not null default ((now() at time zone 'Asia/Seoul')::date),
  photo_path  text not null check (char_length(photo_path) > 0),   -- 사진 필수
  memo        text check (memo is null or char_length(memo) <= 100),
  created_at  timestamptz not null default now(),
  unique (mission_id, check_date)                                  -- 하루 1회
);

create index on public.checkins (mission_id, check_date desc);

create table public.mission_topic_history (
  id          bigint generated always as identity primary key,
  mission_id  uuid not null references public.missions(id) on delete cascade,
  topic       text not null,                   -- 바뀌기 전 주제
  until       timestamptz not null default now()
);

-- ---------- 회원가입 시 프로필 자동 생성 ----------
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

-- ---------- 규칙 1, 2: 인증 날짜는 서버가 KST로 결정 ----------
create or replace function public.prepare_checkin()
returns trigger language plpgsql set search_path = public as $$
begin
  new.user_id    := auth.uid();
  new.check_date := (now() at time zone 'Asia/Seoul')::date;   -- 지난 날짜 채우기 불가
  if not exists (select 1 from missions where id = new.mission_id and user_id = auth.uid()) then
    raise exception '내 미션에만 인증할 수 있어요';
  end if;
  return new;
end $$;

create trigger trg_prepare_checkin
before insert on public.checkins
for each row execute function public.prepare_checkin();

-- ---------- 규칙 3: 주제 변경은 한 달에 한 번 ----------
create or replace function public.limit_topic_change()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.group_id := old.group_id;   -- 소속/주인 변경 금지
  new.user_id  := old.user_id;
  if new.topic is distinct from old.topic then
    if old.topic_changed_at is not null
       and date_trunc('month', old.topic_changed_at at time zone 'Asia/Seoul')
         = date_trunc('month', now() at time zone 'Asia/Seoul') then
      raise exception '주제는 한 달에 한 번만 바꿀 수 있어요';
    end if;
    insert into mission_topic_history (mission_id, topic) values (old.id, old.topic);
    new.topic_changed_at := now();
  else
    new.topic_changed_at := old.topic_changed_at;
  end if;
  return new;
end $$;

create trigger trg_limit_topic_change
before update on public.missions
for each row execute function public.limit_topic_change();

-- ---------- 그룹 생성 / 초대코드 참여 (RPC) ----------
create or replace function public.is_group_member(gid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from group_members where group_id = gid and user_id = auth.uid());
$$;

create or replace function public.create_group(p_name text)
returns public.groups language plpgsql security definer set search_path = public as $$
declare g public.groups;
begin
  insert into groups (name, owner_id) values (p_name, auth.uid()) returning * into g;
  insert into group_members (group_id, user_id) values (g.id, auth.uid());
  return g;
end $$;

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

-- ---------- API 접근 권한 ----------
-- 프로젝트 생성 시 "Grant API access to new tables automatically" 를 끈 경우에도 동작하도록
-- 로그인 사용자에게 명시적으로 권한을 준다. 실제로 무엇을 보고 쓸 수 있는지는 아래 RLS 정책이 정한다.
grant usage on schema public to anon, authenticated;
grant select, insert, update on public.profiles, public.groups, public.group_members,
  public.missions, public.checkins, public.mission_topic_history to authenticated;
grant usage, select on all sequences in schema public to authenticated;
revoke execute on function public.create_group(text), public.join_group(text),
  public.is_group_member(uuid) from public, anon;
grant execute on function public.create_group(text), public.join_group(text),
  public.is_group_member(uuid) to authenticated;

-- ---------- RLS (행 단위 보안) ----------
alter table public.profiles      enable row level security;
alter table public.groups        enable row level security;
alter table public.group_members enable row level security;
alter table public.missions      enable row level security;
alter table public.checkins      enable row level security;
alter table public.mission_topic_history enable row level security;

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

create policy "지난 주제 조회" on public.mission_topic_history for select to authenticated
  using (exists (select 1 from public.missions m
                 where m.id = mission_id and public.is_group_member(m.group_id)));
-- 지난 주제는 트리거만 기록하므로 insert/update/delete 정책 없음

create policy "내 그룹 조회" on public.groups for select to authenticated
  using (public.is_group_member(id));

create policy "그룹 멤버 조회" on public.group_members for select to authenticated
  using (public.is_group_member(group_id));

create policy "그룹 미션 조회" on public.missions for select to authenticated
  using (public.is_group_member(group_id));
create policy "내 미션 만들기" on public.missions for insert to authenticated
  with check (user_id = auth.uid() and public.is_group_member(group_id));
create policy "내 미션 수정" on public.missions for update to authenticated
  using (user_id = auth.uid());

create policy "그룹 인증 조회" on public.checkins for select to authenticated
  using (exists (select 1 from public.missions m
                 where m.id = mission_id and public.is_group_member(m.group_id)));
create policy "내 인증 등록" on public.checkins for insert to authenticated
  with check (user_id = auth.uid());
-- checkins 는 update / delete 정책이 없으므로 수정·삭제 불가

-- ---------- 사진 저장소 ----------
-- 경로 규칙: checkin-photos/{user_id}/{yyyy-mm-dd}.jpg
insert into storage.buckets (id, name, public) values ('checkin-photos', 'checkin-photos', false)
on conflict do nothing;

create policy "내 폴더에 사진 업로드" on storage.objects for insert to authenticated
  with check (bucket_id = 'checkin-photos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "같은 그룹 사진만 조회" on storage.objects for select to authenticated
  using (
    bucket_id = 'checkin-photos'
    and (
      (storage.foldername(objects.name))[1] = auth.uid()::text
      or exists (
        select 1
        from public.checkins c
        join public.missions m on m.id = c.mission_id
        where c.photo_path = objects.name and public.is_group_member(m.group_id)
      )
    )
  );
-- 인증 등록이 실패했을 때 방금 올린 사진을 지우기 위한 정책
create policy "내 사진 삭제" on storage.objects for delete to authenticated
  using (bucket_id = 'checkin-photos' and (storage.foldername(name))[1] = auth.uid()::text);
