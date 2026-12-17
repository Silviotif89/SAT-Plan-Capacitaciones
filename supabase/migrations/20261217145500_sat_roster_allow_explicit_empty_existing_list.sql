create or replace function public.sat_2027_roster_save(p_activity_id text,p_revision integer,p_rows jsonb) returns jsonb
language plpgsql security definer set search_path='' as $f$
declare d text; e record; raw jsonb; p jsonb; checked jsonb:='[]'::jsonb; seen_docs text[]:=array[]::text[];
 nm text; doc text; doc_key text; sex text; company text; duty text; phone text; old_revision int; new_revision int;
begin
 d:=sat_private.sat_roster_delegation_2027();
 if p_revision is null or p_revision<0 then raise exception 'Volvé a abrir la lista antes de guardarla.' using errcode='22023'; end if;
 if jsonb_typeof(p_rows) is distinct from 'array' then raise exception 'Formato de participantes inválido.' using errcode='22023'; end if;
 if jsonb_array_length(p_rows)>500 or octet_length(p_rows::text)>550000 or (p_revision=0 and jsonb_array_length(p_rows)=0) then raise exception 'Registrá de 1 a 500 participantes para crear una lista.' using errcode='22023'; end if;
 select * into e from sat_private.sat_roster_active_plan_2027(d,null) a where a.id=p_activity_id order by a.course_date desc limit 1;
 if not found then raise exception 'Esa capacitación no está vigente en el Plan de tu delegación.' using errcode='42501'; end if;
 for raw in select value from jsonb_array_elements(p_rows)
 loop
   if jsonb_typeof(raw) is distinct from 'object' then raise exception 'Formato de participante inválido.' using errcode='22023'; end if;
   nm:=trim(coalesce(raw->>'name','')); doc:=trim(coalesce(raw->>'document','')); sex:=trim(coalesce(raw->>'sex',''));
   company:=trim(coalesce(raw->>'company','')); duty:=trim(coalesce(raw->>'position','')); phone:=trim(coalesce(raw->>'phone',''));
   if length(nm) not between 1 and 150 or sex not in ('H','M') or length(doc)>35 or length(company)>120 or length(duty)>100 or length(phone)>35 then
    raise exception 'Revisá el nombre, sexo o longitud de los datos en la lista.' using errcode='22023';
   end if;
   doc_key:=regexp_replace(upper(doc),'[^[:alnum:]]','','g');
   if doc<>'' and doc_key='' then raise exception 'Revisá la cédula: dejala vacía si no está disponible.' using errcode='22023'; end if;
   if doc_key<>'' then
    if doc_key=any(seen_docs) then raise exception 'Hay una cédula repetida en la misma capacitación.' using errcode='22023'; end if;
    seen_docs:=array_append(seen_docs,doc_key);
   end if;
   p:=jsonb_build_object('name',nm,'document',doc,'sex',sex,'company',company,'position',duty,'phone',phone);
   checked:=checked||jsonb_build_array(p);
 end loop;
 select revision into old_revision from sat_private.participant_rosters_2027
 where delegation=d and activity_id=p_activity_id for update;
 if not found then
   if p_revision<>0 then raise exception 'La lista cambió. Volvé a abrirla antes de guardar.' using errcode='40001'; end if;
   insert into sat_private.participant_rosters_2027(delegation,activity_id,course_date,course_name,municipality,department,participants)
   values(d,p_activity_id,e.course_date,e.title,e.municipality,e.department,checked)
   on conflict (delegation,activity_id) do nothing returning revision into new_revision;
   if new_revision is null then raise exception 'La lista cambió. Volvé a abrirla antes de guardar.' using errcode='40001'; end if;
 elsif old_revision<>p_revision then
   raise exception 'La lista cambió. Volvé a abrirla antes de guardar.' using errcode='40001';
 else
   update sat_private.participant_rosters_2027 set participants=checked,revision=old_revision+1,updated_at=clock_timestamp(),
   course_date=e.course_date,course_name=e.title,municipality=e.municipality,department=e.department
   where delegation=d and activity_id=p_activity_id returning revision into new_revision;
 end if;
 return jsonb_build_object('revision',new_revision,'count',jsonb_array_length(checked));
end $f$;

create or replace function public.sat_2027_roster_annual() returns jsonb
language plpgsql stable security definer set search_path='' as $f$
declare d text;
begin
 d:=sat_private.sat_roster_delegation_2027();
 return (select jsonb_build_object('delegation',d,'workshops',coalesce(jsonb_agg(jsonb_build_object(
 'date',coalesce(e.course_date,r.course_date),'title',coalesce(e.title,r.course_name),'municipality',coalesce(e.municipality,r.municipality),
 'department',coalesce(e.department,r.department),'participants',r.participants)
 order by coalesce(e.course_date,r.course_date),coalesce(e.title,r.course_name),r.activity_id),'[]'::jsonb))
 from sat_private.participant_rosters_2027 r
 left join lateral (select a.* from sat_private.sat_roster_active_plan_2027(d,null) a where a.id=r.activity_id order by course_date desc limit 1) e on true
 where r.delegation=d and jsonb_array_length(r.participants)>0);
end $f$;

