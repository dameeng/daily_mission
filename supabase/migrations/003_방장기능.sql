-- =====================================================================
-- 업데이트 3 (2026-12-01): 방장 기능
--   - 그룹을 만든 사람이 방장 (groups.owner_id, 기존과 같음)
--   - 방장만 멤버 내보내기, 방장 넘기기 가능
--   - 방장이 나가거나 탈퇴하면 가장 먼저 들어온 멤버가 자동으로 방장 (기존 leave_group / delete_my_account 그대로)
-- SQL Editor 에 붙여넣고 한 번 실행하세요.
-- =====================================================================

-- 멤버 내보내기: 그 멤버의 이 그룹 미션·인증 기록도 함께 지운다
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

revoke execute on function public.kick_member(uuid, uuid), public.transfer_owner(uuid, uuid) from public, anon;
grant execute on function public.kick_member(uuid, uuid), public.transfer_owner(uuid, uuid) to authenticated;
