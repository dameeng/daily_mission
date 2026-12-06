-- =====================================================================
-- 012 알림: 앱 안 알림 목록 + 휴대폰 푸시 (2026-12-06)
--   - 친구가 미션을 시작했을 때 (시작·끝 2장)
--   - 친구가 미션 인증을 완료했을 때 (1장 / 끝 사진 / 여러 장 최소 장수)
--   - 내 인증 사진에 친구가 댓글을 달았을 때
--   알림은 DB 트리거가 만들고, 푸시는 Edge Function(send-push)이 보낸다.
--   푸시 서명 키(VAPID)는 send-push 가 처음 실행될 때 스스로 만들어 private 스키마에 저장한다.
-- SQL Editor 에 붙여넣고 한 번 실행하세요.
-- =====================================================================

create extension if not exists pg_net with schema extensions;   -- 알림 보낼 때 send-push 호출 (함수는 net 스키마)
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
