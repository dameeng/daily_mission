-- =====================================================================
-- 007 인증 사진 댓글 + 응원 이모지 (2026-12-02)
--   - 같은 그룹 사람만 보고 쓸 수 있다 (사진과 같은 규칙)
--   - 댓글은 최대 200자, 수정 없음
--   - 댓글 지우기: 내가 쓴 댓글, 또는 내 사진에 달린 댓글
--   - 응원 이모지: ❤️ 👏 🔥 💪 를 사진마다 한 번씩 눌렀다 뗐다 할 수 있다
-- SQL Editor 에 붙여넣고 한 번 실행하세요.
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
