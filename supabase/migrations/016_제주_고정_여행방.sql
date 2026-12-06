-- =====================================================================
-- 016. 제주 여행방은 하나로 고정 (미션 그룹처럼 초대코드로만 들어온다)
--   - 앱에서 여행방을 새로 만들 수 없게 create_trip 함수를 지운다
--   - 모두 나가도 방이 지워지지 않게 drop_empty_trip 트리거를 지운다
--   - "🍊 제주 여행" 방 하나를 만들어 둔다. 초대코드는 DB가 임의로 정한다 (8자리)
-- =====================================================================
drop trigger if exists drop_empty_trip on public.trip_members;
drop function if exists public.drop_empty_trip();
drop function if exists public.create_trip(text);

insert into public.trips (name, owner_id)
select '🍊 제주 여행', null
where not exists (select 1 from public.trips where name = '🍊 제주 여행');
