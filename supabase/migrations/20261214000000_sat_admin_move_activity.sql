begin;

create or replace function public.sat_admin_move_activity(
  p_source_period date,
  p_destination_period date,
  p_delegation text,
  p_activity_id text,
  p_expected_source_updated_at timestamptz,
  p_expected_destination_updated_at timestamptz,
  p_activity_patch jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $sat$
declare
  source_id uuid;
  source_region text;
  source_activities jsonb;
  source_updated_at timestamptz;
  source_status text;
  destination_id uuid;
  destination_activities jsonb;
  destination_updated_at timestamptz;
  destination_status text;
  destination_exists boolean := false;
  destination_created boolean := false;
  activity_count integer := 0;
  activity_date date;
  source_activity jsonb;
  moved_activity jsonb;
  remaining_source_activities jsonb;
  move_history jsonb;
  actor_email text;
  moved_at timestamptz;
  period_to_lock date;
  patch_key text;
begin
  if (select auth.role()) is distinct from 'authenticated'
     or (select auth.jwt()->>'email') is distinct from 'ddt36@intur.local' then
    raise exception 'Solo la administración DDT puede cambiar el mes de una capacitación'
      using errcode = '42501';
  end if;

  if p_source_period is null or p_destination_period is null
     or extract(day from p_source_period) is distinct from 1
     or extract(day from p_destination_period) is distinct from 1 then
    raise exception 'Los períodos deben ser el primer día de cada mes'
      using errcode = '22023';
  end if;
  if p_source_period = p_destination_period then
    raise exception 'El mes de origen y destino deben ser distintos'
      using errcode = '22023';
  end if;
  if nullif(pg_catalog.btrim(coalesce(p_delegation, '')), '') is null
     or nullif(pg_catalog.btrim(coalesce(p_activity_id, '')), '') is null then
    raise exception 'Delegación y capacitación son obligatorias'
      using errcode = '22023';
  end if;
  if p_expected_source_updated_at is null then
    raise exception 'Actualizá el plan de origen antes de mover la capacitación'
      using errcode = '40001';
  end if;
  if pg_catalog.jsonb_typeof(p_activity_patch) is distinct from 'object' then
    raise exception 'Los cambios de la capacitación no son válidos'
      using errcode = '22023';
  end if;
  if (p_activity_patch - array[
    'activityType', 'topic', 'date', 'additionalDates', 'startTime', 'endTime',
    'municipality', 'location', 'modality', 'trainingProvider',
    'participatingInstitutions', 'responsible', 'ddtFacilitator',
    'projectedParticipants', 'observations'
  ]) <> '{}'::jsonb then
    raise exception 'El cambio contiene campos que no se pueden editar'
      using errcode = '22023';
  end if;

  begin
    activity_date := (p_activity_patch->>'date')::date;
  exception when others then
    raise exception 'La fecha principal debe ser una fecha válida del mes destino'
      using errcode = '22023';
  end;
  if pg_catalog.date_trunc('month', activity_date)::date is distinct from p_destination_period then
    raise exception 'La fecha principal debe pertenecer al mes destino'
      using errcode = '22023';
  end if;

  -- Movement calls lock both period/delegation keys in the same order.
  -- Ordinary one-row edits remain protected by the updated_at checks below.
  for period_to_lock in
    select locked_period
    from (values (p_source_period), (p_destination_period)) as periods(locked_period)
    order by locked_period
  loop
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        'sat_admin_move_activity:' || p_delegation || ':' || period_to_lock::text,
        0
      )
    );
  end loop;

  if p_source_period = date '2026-11-01' then
    select id, region, activities, updated_at, status
      into source_id, source_region, source_activities, source_updated_at, source_status
      from public.sat_november_2026_plans
      where delegation = p_delegation
      for update;
  else
    select id, region, activities, updated_at, status
      into source_id, source_region, source_activities, source_updated_at, source_status
      from public.sat_monthly_plans
      where period = p_source_period and delegation = p_delegation
      for update;
  end if;
  if not found then
    raise exception 'No se encontró el plan de origen. Actualizá la vista e intentá de nuevo.'
      using errcode = '40001';
  end if;
  if source_updated_at is distinct from p_expected_source_updated_at then
    raise exception 'El plan de origen cambió mientras editabas. Actualizá la vista e intentá de nuevo.'
      using errcode = '40001';
  end if;

  select pg_catalog.count(*)::integer
    into activity_count
    from pg_catalog.jsonb_array_elements(source_activities) as item(value)
    where item.value->>'id' = p_activity_id;
  if activity_count <> 1 then
    raise exception 'La capacitación ya no está una sola vez en el plan de origen. Actualizá la vista.'
      using errcode = '40001';
  end if;
  select item.value
    into source_activity
    from pg_catalog.jsonb_array_elements(source_activities) as item(value)
    where item.value->>'id' = p_activity_id
    limit 1;

  if p_destination_period = date '2026-11-01' then
    select id, activities, updated_at, status
      into destination_id, destination_activities, destination_updated_at, destination_status
      from public.sat_november_2026_plans
      where delegation = p_delegation
      for update;
  else
    select id, activities, updated_at, status
      into destination_id, destination_activities, destination_updated_at, destination_status
      from public.sat_monthly_plans
      where period = p_destination_period and delegation = p_delegation
      for update;
  end if;
  destination_exists := found;
  if destination_exists then
    if p_expected_destination_updated_at is null
       or destination_updated_at is distinct from p_expected_destination_updated_at then
      raise exception 'El plan destino cambió mientras editabas. Actualizá la vista e intentá de nuevo.'
        using errcode = '40001';
    end if;
    if exists (
      select 1
      from pg_catalog.jsonb_array_elements(destination_activities) as item(value)
      where item.value->>'id' = p_activity_id
    ) then
      raise exception 'La capacitación ya existe en el plan destino. Actualizá la vista.'
        using errcode = '40001';
    end if;
  elsif p_expected_destination_updated_at is not null then
    raise exception 'El plan destino cambió mientras editabas. Actualizá la vista e intentá de nuevo.'
      using errcode = '40001';
  end if;

  moved_activity := source_activity;
  for patch_key in select pg_catalog.jsonb_object_keys(p_activity_patch)
  loop
    moved_activity := pg_catalog.jsonb_set(
      moved_activity, array[patch_key], p_activity_patch->patch_key, true
    );
  end loop;
  if source_activity ? 'moveHistory'
     and pg_catalog.jsonb_typeof(source_activity->'moveHistory') is distinct from 'array' then
    raise exception 'El historial de cambios de la capacitación no es válido'
      using errcode = '22023';
  end if;
  actor_email := coalesce(auth.jwt()->>'email', 'Administrador DDT');
  moved_at := pg_catalog.clock_timestamp();
  move_history := coalesce(moved_activity->'moveHistory', '[]'::jsonb)
    || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'fromPeriod', pg_catalog.to_char(p_source_period, 'YYYY-MM'),
      'toPeriod', pg_catalog.to_char(p_destination_period, 'YYYY-MM'),
      'movedAt', moved_at,
      'movedBy', actor_email
    ));
  moved_activity := pg_catalog.jsonb_set(moved_activity, '{moveHistory}', move_history, true);

  select coalesce(
      pg_catalog.jsonb_agg(item.value order by item.ordinality),
      '[]'::jsonb
    )
    into remaining_source_activities
    from pg_catalog.jsonb_array_elements(source_activities) with ordinality as item(value, ordinality)
    where item.value->>'id' is distinct from p_activity_id;

  if p_source_period = date '2026-11-01' then
    update public.sat_november_2026_plans
      set activities = remaining_source_activities, updated_at = moved_at
      where id = source_id;
  else
    update public.sat_monthly_plans
      set activities = remaining_source_activities, updated_at = moved_at
      where id = source_id;
  end if;

  if destination_exists then
    if p_destination_period = date '2026-11-01' then
      update public.sat_november_2026_plans
        set activities = destination_activities || pg_catalog.jsonb_build_array(moved_activity),
            updated_at = moved_at
        where id = destination_id;
    else
      update public.sat_monthly_plans
        set activities = destination_activities || pg_catalog.jsonb_build_array(moved_activity),
            updated_at = moved_at
        where id = destination_id;
    end if;
  else
    if p_destination_period = date '2026-11-01' then
      insert into public.sat_november_2026_plans (
        id, region, delegation, registrant_name, registrant_role,
        registrant_email, registrant_phone, activities, status, edit_token,
        created_at, updated_at
      ) values (
        pg_catalog.gen_random_uuid(), source_region, p_delegation, '', '', '', '',
        pg_catalog.jsonb_build_array(moved_activity), 'BORRADOR',
        pg_catalog.gen_random_uuid(), moved_at, moved_at
      );
    else
      insert into public.sat_monthly_plans (
        id, region, delegation, registrant_name, registrant_role,
        registrant_email, registrant_phone, activities, status, edit_token,
        created_at, updated_at, period
      ) values (
        pg_catalog.gen_random_uuid(), source_region, p_delegation, '', '', '', '',
        pg_catalog.jsonb_build_array(moved_activity), 'BORRADOR',
        pg_catalog.gen_random_uuid(), moved_at, moved_at, p_destination_period
      );
    end if;
    destination_created := true;
    destination_status := 'BORRADOR';
  end if;

  return pg_catalog.jsonb_build_object(
    'moved', true,
    'source_period', pg_catalog.to_char(p_source_period, 'YYYY-MM'),
    'destination_period', pg_catalog.to_char(p_destination_period, 'YYYY-MM'),
    'destination_created', destination_created,
    'source_status', source_status,
    'destination_status', destination_status
  );
exception when unique_violation then
  raise exception 'El plan destino se creó durante el cambio. No se movió la capacitación; actualizá la vista.'
    using errcode = '40001';
end;
$sat$;

revoke all on function public.sat_admin_move_activity(date, date, text, text, timestamptz, timestamptz, jsonb)
  from public, anon;
grant execute on function public.sat_admin_move_activity(date, date, text, text, timestamptz, timestamptz, jsonb)
  to authenticated;

commit;
