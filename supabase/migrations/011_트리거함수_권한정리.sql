-- =====================================================================
-- 011 트리거 전용 함수는 밖에서 부를 수 없게 (2026-12-06)
--   - Supabase 보안 검사(Security Advisor)의 "Public Can Execute SECURITY DEFINER Function" 경고 정리
--   - 아래 함수들은 DB가 트리거로만 쓰는 함수라 앱 동작은 바뀌지 않는다
--   - rls_auto_enable 은 Supabase가 만든 함수라, 있을 때만 권한을 정리한다
-- SQL Editor 에 붙여넣고 한 번 실행하세요.
-- =====================================================================

revoke execute on function
  public.handle_new_user(),
  public.limit_topic_change(),
  public.limit_mission_count(),
  public.check_checkin_photo(),
  public.after_checkin_photo()
from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname = 'rls_auto_enable') then
    execute 'revoke execute on function public.rls_auto_enable() from public, anon, authenticated';
  end if;
end $$;
