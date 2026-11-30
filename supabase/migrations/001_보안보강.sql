-- =====================================================================
-- 보안 보강 (2026-11-30)
-- 이미 schema.sql 을 실행한 프로젝트에서 SQL Editor > New query 에 붙여넣고 한 번 실행하세요.
-- 여러 번 실행해도 안전합니다.
-- =====================================================================

-- 1) 프로필(닉네임): 로그인한 아무나가 아니라, 나와 같은 그룹 사람 것만 보이게
drop policy if exists "프로필 조회" on public.profiles;
drop policy if exists "같은 그룹 프로필만 조회" on public.profiles;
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

-- 2) 인증 사진: 로그인한 아무나가 아니라, 내 사진과 같은 그룹 사람 사진만 볼 수 있게
drop policy if exists "로그인 사용자는 사진 조회" on storage.objects;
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
        where c.photo_path = objects.name and public.is_group_member(m.group_id)
      )
    )
  );

-- 3) 초대코드: 6자리 → 8자리, 예측하기 어려운 난수로 (새로 만드는 그룹부터 적용)
alter table public.groups
  alter column invite_code set default upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));

-- 4) 로그인하지 않은 사람은 그룹 만들기·참여 함수를 부를 수 없게
revoke execute on function public.create_group(text), public.join_group(text),
  public.is_group_member(uuid) from public, anon;
grant execute on function public.create_group(text), public.join_group(text),
  public.is_group_member(uuid) to authenticated;
