-- =====================================================================
-- 006 인증 방식은 언제든지 변경 (2026-12-02)
--   - 사진 1장 / 시작·끝 2장 은 횟수 제한 없이 바꿀 수 있다
--   - 한 달에 한 번 제한은 "주제" 를 바꿀 때만 적용
--   - 단, 오늘 시작 사진만 올리고 끝 사진을 아직 안 올린(진행 중) 미션은
--     끝 사진을 올린 뒤에 바꿀 수 있다 (인증이 꼬이지 않게)
-- 005 를 실행한 뒤에 SQL Editor 에 붙여넣고 한 번 실행하세요.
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
