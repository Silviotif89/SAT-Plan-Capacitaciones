create table if not exists sat_private.participant_rosters_2027 (
 delegation text not null,
 activity_id text not null,
 course_date date not null check (course_date >= date '2027-01-01' and course_date < date '2028-01-01'),
 course_name text not null, municipality text not null, department text not null,
 participants jsonb not null default '[]'::jsonb check (jsonb_typeof(participants)='array'),
 revision int not null default 1 check(revision>0),
 updated_at timestamptz not null default clock_timestamp(),
 primary key (delegation,activity_id)
);
alter table sat_private.participant_rosters_2027 enable row level security;
revoke all on sat_private.participant_rosters_2027 from public,anon,authenticated;

create or replace function sat_private.sat_roster_delegation_2027() returns text
language plpgsql stable security definer set search_path='' as $f$
declare d text;
begin
 if auth.uid() is null then raise exception 'Iniciá sesión con tu delegación.' using errcode='42501'; end if;
 select a.delegation into d from public.sat_my_account() a
 where not a.must_change_password and exists(
 select 1 from sat_private.delegation_report_goals g where g.report_year=2027 and
 lower(translate(trim(g.delegation),'ÁÉÍÓÚáéíóú','AEIOUaeiou'))=lower(translate(trim(a.delegation),'ÁÉÍÓÚáéíóú','AEIOUaeiou')));
 if d is null then raise exception 'El acceso a Base de datos requiere una cuenta activa de delegación.' using errcode='42501'; end if;
 return d;
end $f$;
revoke all on function sat_private.sat_roster_delegation_2027() from public,anon,authenticated;

create or replace function sat_private.sat_roster_active_plan_2027(d text, m integer default null)
returns table(id text, title text, course_date date, municipality text, department text)
language sql stable set search_path='' as $f$
 select x->>'id',trim(x->>'topic'),(x->>'date')::date,coalesce(trim(x->>'municipality'),''),p.delegation
 from public.sat_monthly_plans p
 cross join lateral jsonb_array_elements(case when jsonb_typeof(p.activities::jsonb)='array' then p.activities::jsonb else '[]'::jsonb end) as v(x)
 where p.delegation=d and p.period>=date '2027-01-01' and p.period<date '2028-01-01'
 and (m is null or extract(month from p.period)=m)
 and (x->>'date') ~ '^2027-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$'
 and left(x->>'date',7)=to_char(p.period,'YYYY-MM')
 and length(trim(x->>'id')) between 1 and 200
 and length(trim(x->>'topic'))>0
 and coalesce(lower(x->>'draft'),'false')<>'true'
 and upper(coalesce(x->>'status','')) not in ('CANCELADA','CANCELADO','ARCHIVADA','ARCHIVADO')
 and coalesce(lower(x->>'isArchived'),'false')<>'true'
 $f$;
revoke all on function sat_private.sat_roster_active_plan_2027(text,integer) from public,anon,authenticated;

create or replace function public.sat_2027_roster_events(p_month int) returns jsonb
language plpgsql stable security definer set search_path='' as $f$
declare d text;
begin
 d:=sat_private.sat_roster_delegation_2027();
 if p_month is null or p_month not between 1 and 12 then raise exception 'Seleccioná un mes de 2027.' using errcode='22023'; end if;
 return (select jsonb_build_object('delegation',d,'events',coalesce(jsonb_agg(to_jsonb(e) order by e.course_date,e.title,e.id),'[]'::jsonb))
 from sat_private.sat_roster_active_plan_2027(d,p_month) e);
end $f$;

create or replace function public.sat_2027_roster_read(p_activity_id text) returns jsonb
language plpgsql stable security definer set search_path='' as $f$
declare d text; out jsonb;
begin
 d:=sat_private.sat_roster_delegation_2027();
 if not exists(select 1 from sat_private.sat_roster_active_plan_2027(d,null) e where e.id=p_activity_id) then
 raise exception 'Esa capacitación no está vigente en el Plan de tu delegación.' using errcode='42501'; end if;
 select jsonb_build_object('revision',r.revision,'participants',r.participants) into out
 from sat_private.participant_rosters_2027 r where r.delegation=d and r.activity_id=p_activity_id;
 return coalesce(out,jsonb_build_object('revision',0,'participants','[]'::jsonb));
end $f$;

create or replace function public.sat_2027_roster_save(p_activity_id text,p_revision integer,p_rows jsonb) returns jsonb
language plpgsql security definer set search_path='' as $f$
declare d text; e record; raw jsonb; p jsonb; checked jsonb:='[]'::jsonb; seen_docs text[]:=array[]::text[];
 nm text; doc text; doc_key text; sex text; company text; duty text; phone text; old_revision int; new_revision int;
begin
 d:=sat_private.sat_roster_delegation_2027();
 if p_revision is null or p_revision<0 then raise exception 'Volvé a abrir la lista antes de guardarla.' using errcode='22023'; end if;
 if jsonb_typeof(p_rows) is distinct from 'array' then raise exception 'Formato de participantes inválido.' using errcode='22023'; end if;
 if jsonb_array_length(p_rows) not between 1 and 500 or octet_length(p_rows::text)>550000 then raise exception 'Registrá de 1 a 500 participantes por capacitación.' using errcode='22023'; end if;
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
 where r.delegation=d);
end $f$;

revoke all on function public.sat_2027_roster_events(int),public.sat_2027_roster_read(text),public.sat_2027_roster_save(text,int,jsonb),public.sat_2027_roster_annual() from public,anon,authenticated;
grant execute on function public.sat_2027_roster_events(int),public.sat_2027_roster_read(text),public.sat_2027_roster_save(text,int,jsonb),public.sat_2027_roster_annual() to authenticated;
notify pgrst, 'reload schema';