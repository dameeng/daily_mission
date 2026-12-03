-- =====================================================================
-- 010 내 인증 메모는 언제든지 고칠 수 있게 (2026-12-04)
--   - 시작 사진을 올린 뒤 운동하면서 메모를 계속 고치거나 덧붙일 수 있다
--   - 완료한 뒤에도, 지난 날짜여도 내 인증의 메모는 고칠 수 있다 (사진·날짜는 그대로)
--   - 메모는 100자까지
-- SQL Editor 에 붙여넣고 한 번 실행하세요.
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
