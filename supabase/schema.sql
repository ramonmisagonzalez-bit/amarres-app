-- AMARRES · esquema de la nube (Supabase)
-- Pegar entero en Supabase › SQL Editor › New query › Run. Se puede ejecutar más de una vez.
--
-- Perfiles:
--   admin       → Ramón (plataforma AMARRES): ve y gestiona todos los puertos.
--   oficina     → personal de gestión de un puerto: todo lo de su puerto.
--   revisor     → marinería de un puerto: rutas y revisiones de su puerto.
--   propietario → dueño de uno o varios barcos: solo sus barcos y sus informes (en uno o varios puertos).
-- Además, cada informe tiene un enlace secreto que el propietario puede abrir sin cuenta.

-- ===== Tablas =====
create table if not exists public.ports (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.platform_admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);

create table if not exists public.members (
  user_id uuid not null references auth.users(id) on delete cascade,
  port_id uuid not null references public.ports(id) on delete cascade,
  role text not null,
  name text not null default '',
  primary key (user_id, port_id)
);
alter table public.members drop constraint if exists members_role_check;
alter table public.members add constraint members_role_check check (role in ('oficina', 'revisor', 'propietario'));

-- Qué barcos ve cada propietario
create table if not exists public.owner_boats (
  user_id uuid not null references auth.users(id) on delete cascade,
  port_id uuid not null references public.ports(id) on delete cascade,
  boat_id text not null,
  primary key (user_id, port_id, boat_id)
);

-- Datos de la app por puerto: ajustes, barcos, revisores, visitas, incidencias y presupuestos (JSON).
create table if not exists public.items (
  port_id uuid not null references public.ports(id) on delete cascade,
  kind text not null check (kind in ('settings', 'boats', 'workers', 'visits', 'incidents', 'quotes')),
  id text not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid(),
  primary key (port_id, kind, id)
);
alter table public.items drop constraint if exists items_kind_check;
alter table public.items add constraint items_kind_check check (kind in ('settings', 'boats', 'workers', 'visits', 'incidents', 'quotes', 'prefs', 'boatopts'));
create index if not exists items_report_token on public.items ((data->>'reportToken')) where kind = 'visits';
-- Valoraciones de los propietarios (1 a 5 estrellas + comentario). Solo las ve la oficina del puerto y el admin.
create table if not exists public.ratings (
  port_id uuid not null references public.ports(id) on delete cascade,
  visit_id text not null,
  worker_id text,
  boat_id text,
  stars int not null check (stars between 1 and 5),
  comment text not null default '',
  created_at timestamptz not null default now(),
  primary key (port_id, visit_id)
);

-- Altas de propietarios desde el enlace o QR del puerto (la oficina las aprueba)
alter table public.ports add column if not exists signup_code text unique;
create table if not exists public.signups (
  id uuid primary key default gen_random_uuid(),
  port_id uuid not null references public.ports(id) on delete cascade,
  data jsonb not null,
  status text not null default 'pendiente' check (status in ('pendiente', 'aprobada', 'rechazada')),
  boat_id text,
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid
);

create index if not exists items_visit_boat on public.items (port_id, (data->>'boatId')) where kind = 'visits';

-- ===== Funciones de permisos =====
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.platform_admins where user_id = auth.uid());
$$;

-- Personal del puerto (oficina o revisor) o admin
create or replace function public.is_staff(p uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_admin() or exists (select 1 from public.members m where m.port_id = p and m.user_id = auth.uid() and m.role in ('oficina', 'revisor'));
$$;

create or replace function public.is_office(p uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_admin() or exists (select 1 from public.members m where m.port_id = p and m.user_id = auth.uid() and m.role = 'oficina');
$$;

create or replace function public.owns_boat(p uuid, b text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.owner_boats o where o.port_id = p and o.boat_id = b and o.user_id = auth.uid());
$$;

create or replace function public.is_owner_in(p uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.owner_boats o where o.port_id = p and o.user_id = auth.uid());
$$;

-- ===== Seguridad por filas =====
alter table public.ports enable row level security;
alter table public.platform_admins enable row level security;
alter table public.members enable row level security;
alter table public.owner_boats enable row level security;
alter table public.items enable row level security;
alter table public.ratings enable row level security;
alter table public.signups enable row level security;

drop policy if exists ratings_office on public.ratings;
create policy ratings_office on public.ratings for select using (public.is_office(port_id));

drop policy if exists signups_office_read on public.signups;
create policy signups_office_read on public.signups for select using (public.is_office(port_id));
drop policy if exists signups_office_update on public.signups;
create policy signups_office_update on public.signups for update using (public.is_office(port_id)) with check (public.is_office(port_id));
drop policy if exists signups_office_delete on public.signups;
create policy signups_office_delete on public.signups for delete using (public.is_office(port_id));

drop policy if exists ports_read on public.ports;
create policy ports_read on public.ports for select
  using (public.is_admin() or exists (select 1 from public.members m where m.port_id = id and m.user_id = auth.uid()));

drop policy if exists admins_read on public.platform_admins;
create policy admins_read on public.platform_admins for select using (user_id = auth.uid());

drop policy if exists members_read on public.members;
create policy members_read on public.members for select using (user_id = auth.uid() or public.is_office(port_id));

drop policy if exists owner_boats_read on public.owner_boats;
create policy owner_boats_read on public.owner_boats for select using (user_id = auth.uid() or public.is_office(port_id));

-- Personal: lee y escribe todo lo de su puerto
drop policy if exists items_all on public.items;
drop policy if exists items_staff on public.items;
create policy items_staff on public.items for all using (public.is_staff(port_id)) with check (public.is_staff(port_id));

-- Propietario: solo lectura de sus barcos, sus informes cerrados, nombres de revisores y nombre del puerto
drop policy if exists items_owner_read on public.items;
create policy items_owner_read on public.items for select using (
  (kind = 'boats' and public.owns_boat(port_id, id)) or
  (kind = 'visits' and data->>'closedAt' is not null and public.owns_boat(port_id, data->>'boatId')) or
  (kind = 'quotes' and public.owns_boat(port_id, data->>'boatId')) or
  (kind = 'prefs' and public.owns_boat(port_id, data->>'boatId')) or
  (kind = 'boatopts' and public.owns_boat(port_id, id)) or
  (kind in ('workers', 'settings') and public.is_owner_in(port_id))
);

-- ===== Informe por enlace secreto (sin cuenta) =====
create or replace function public.get_report(p_token text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'visit', v.data,
    'boat', b.data,
    'port', p.name,
    'workers', (select coalesce(jsonb_agg(w.data), '[]'::jsonb) from public.items w where w.port_id = v.port_id and w.kind = 'workers'),
    'quoted', exists (select 1 from public.items q where q.port_id = v.port_id and q.kind = 'quotes' and q.data->>'visitId' = v.id),
    'rated', exists (select 1 from public.ratings r where r.port_id = v.port_id and r.visit_id = v.id)
  )
  from public.items v
  join public.ports p on p.id = v.port_id
  left join public.items b on b.port_id = v.port_id and b.kind = 'boats' and b.id = v.data->>'boatId'
  where v.kind = 'visits' and length(p_token) >= 20 and v.data->>'reportToken' = p_token and v.data->>'closedAt' is not null
  limit 1;
$$;

create or replace function public.request_quote(p_token text) returns boolean
language plpgsql security definer set search_path = public as $$
declare v record; txt text; qid text;
begin
  select * into v from public.items where kind = 'visits' and length(p_token) >= 20 and data->>'reportToken' = p_token limit 1;
  if not found then return false; end if;
  if exists (select 1 from public.items where port_id = v.port_id and kind = 'quotes' and data->>'visitId' = v.id) then return true; end if;
  select string_agg((pt->>'label') || coalesce(': ' || nullif(pt->>'note', ''), ''), ' · ') into txt
    from jsonb_array_elements(v.data->'points') pt where pt->>'state' = 'incidencia';
  qid := replace(gen_random_uuid()::text, '-', '');
  insert into public.items (port_id, kind, id, data, updated_by)
  values (v.port_id, 'quotes', qid, jsonb_build_object('id', qid, 'visitId', v.id, 'boatId', v.data->>'boatId',
          'text', coalesce(txt, 'Revisar puntos no comprobados'), 'createdAt', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'status', 'pedido'), auth.uid());
  return true;
end;
$$;

-- ===== Gestión de puertos y personas =====
-- Limpieza de versiones anteriores de este archivo
drop function if exists public.is_member(uuid) cascade;
drop function if exists public.create_port(text, text);
drop function if exists public.add_member(uuid, text, text, text);

-- Solo el admin crea puertos
create or replace function public.create_port(p_name text) returns uuid
language plpgsql security definer set search_path = public as $$
declare pid uuid;
begin
  if not public.is_admin() then raise exception 'Solo el administrador de AMARRES puede crear puertos'; end if;
  insert into public.ports (name) values (p_name) returning id into pid;
  return pid;
end;
$$;

-- Oficina o admin añade a alguien ya registrado en la app (por correo)
create or replace function public.add_member(p_port uuid, p_email text, p_role text, p_name text, p_boat_id text default null) returns text
language plpgsql security definer set search_path = public, auth as $$
declare uid uuid;
begin
  if not public.is_office(p_port) then raise exception 'Solo la oficina del puerto o el administrador pueden añadir personas'; end if;
  if p_role not in ('oficina', 'revisor', 'propietario') then raise exception 'Perfil no válido'; end if;
  select id into uid from auth.users where lower(email) = lower(trim(p_email)) limit 1;
  if uid is null then return 'no_registrado'; end if;
  insert into public.members (user_id, port_id, role, name) values (uid, p_port, p_role, p_name)
  on conflict (user_id, port_id) do update set role = excluded.role, name = excluded.name;
  if p_role = 'propietario' and p_boat_id is not null then
    insert into public.owner_boats (user_id, port_id, boat_id) values (uid, p_port, p_boat_id) on conflict do nothing;
  end if;
  return 'ok';
end;
$$;

create or replace function public.remove_member(p_port uuid, p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_office(p_port) then raise exception 'Sin permiso'; end if;
  delete from public.owner_boats where port_id = p_port and user_id = p_user;
  delete from public.members where port_id = p_port and user_id = p_user;
end;
$$;

-- Equipo y propietarios de un puerto, con su correo (para la oficina y el admin)
create or replace function public.list_members(p_port uuid) returns table (user_id uuid, email text, role text, name text, boats text[])
language sql stable security definer set search_path = public, auth as $$
  select m.user_id, u.email::text, m.role, m.name,
         array(select o.boat_id from public.owner_boats o where o.port_id = m.port_id and o.user_id = m.user_id)
  from public.members m join auth.users u on u.id = m.user_id
  where m.port_id = p_port and public.is_office(p_port)
  order by m.role, m.name;
$$;

-- Vista general para el admin
create or replace function public.admin_overview() returns table (port_id uuid, name text, created_at timestamptz, boats bigint, active_boats bigint, visits_month bigint, visits_done_month bigint, open_incidents bigint, people bigint)
language sql stable security definer set search_path = public as $$
  select p.id, p.name, p.created_at,
    (select count(*) from public.items i where i.port_id = p.id and i.kind = 'boats'),
    (select count(*) from public.items i where i.port_id = p.id and i.kind = 'boats' and (i.data->>'active')::boolean),
    (select count(*) from public.items i where i.port_id = p.id and i.kind = 'visits' and left(i.data->>'date', 7) = to_char(now(), 'YYYY-MM')),
    (select count(*) from public.items i where i.port_id = p.id and i.kind = 'visits' and left(i.data->>'date', 7) = to_char(now(), 'YYYY-MM') and i.data->>'closedAt' is not null),
    (select count(*) from public.items i where i.port_id = p.id and i.kind = 'incidents' and i.data->>'status' = 'abierta'),
    (select count(*) from public.members m where m.port_id = p.id)
  from public.ports p
  where public.is_admin()
  order by p.created_at;
$$;

-- El propietario elige sus días de revisión del mes siguiente (antes del día de cierre que fija el puerto)
create or replace function public.set_preferences(p_port uuid, p_boat text, p_month text, p_dates text[]) returns text
language plpgsql security definer set search_path = public as $$
declare cutoff int; m date; d text; pid text;
begin
  if not (public.owns_boat(p_port, p_boat) or public.is_office(p_port)) then raise exception 'Sin permiso sobre este barco'; end if;
  if p_month !~ '^\d{4}-\d{2}$' then raise exception 'Mes no válido'; end if;
  m := (p_month || '-01')::date;
  select coalesce((data->>'prefsCutoffDay')::int, 25) into cutoff from public.items where port_id = p_port and kind = 'settings' and id = 'port';
  cutoff := coalesce(cutoff, 25);
  if not public.is_office(p_port) and (current_date >= m or current_date > (m - interval '1 month')::date + (cutoff - 1)) then
    return 'cerrado';
  end if;
  foreach d in array coalesce(p_dates, '{}') loop
    if left(d, 7) <> p_month then raise exception 'Fecha fuera del mes'; end if;
  end loop;
  pid := p_boat || ':' || p_month;
  insert into public.items (port_id, kind, id, data) values (p_port, 'prefs', pid,
    jsonb_build_object('id', pid, 'boatId', p_boat, 'month', p_month, 'dates', to_jsonb(p_dates), 'updatedAt', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')))
  on conflict (port_id, kind, id) do update set data = excluded.data, updated_at = now(), updated_by = auth.uid();
  return 'ok';
end;
$$;
grant execute on function public.set_preferences(uuid, text, text, text[]) to authenticated;

-- ===== Valoración del propietario (desde el informe, con o sin cuenta) =====
create or replace function public.rate_report(p_token text, p_stars int, p_comment text default '') returns boolean
language plpgsql security definer set search_path = public as $$
declare v record;
begin
  if p_stars is null or p_stars < 1 or p_stars > 5 then raise exception 'La nota va de 1 a 5'; end if;
  select * into v from public.items where kind = 'visits' and length(p_token) >= 20 and data->>'reportToken' = p_token and data->>'closedAt' is not null limit 1;
  if not found then return false; end if;
  insert into public.ratings (port_id, visit_id, worker_id, boat_id, stars, comment)
  values (v.port_id, v.id, v.data->>'workerId', v.data->>'boatId', p_stars, left(coalesce(p_comment, ''), 1000))
  on conflict (port_id, visit_id) do update set stars = excluded.stars, comment = excluded.comment, created_at = now();
  return true;
end;
$$;

-- ===== Nivel de revisión y autorización para subir a bordo (lo decide el propietario) =====
-- p_authorize: true = autoriza ahora, false = retira la autorización, null = no cambia.
create or replace function public.owner_set_options(p_port uuid, p_boat text, p_nivel text, p_authorize boolean default null) returns text
language plpgsql security definer set search_path = public, auth as $$
declare cur jsonb; em text; nm text;
begin
  if not public.owns_boat(p_port, p_boat) then raise exception 'Sin permiso sobre este barco'; end if;
  if p_nivel not in ('basica', 'completa') then raise exception 'Nivel no válido'; end if;
  select data into cur from public.items where port_id = p_port and kind = 'boatopts' and id = p_boat;
  cur := coalesce(cur, jsonb_build_object('id', p_boat, 'boatId', p_boat));
  cur := cur || jsonb_build_object('nivel', p_nivel, 'updatedAt', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));
  if p_authorize is true then
    select email::text into em from auth.users where id = auth.uid();
    select name into nm from public.members where user_id = auth.uid() and port_id = p_port;
    cur := cur || jsonb_build_object('auth', jsonb_build_object('at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
             'userId', auth.uid(), 'email', em, 'name', coalesce(nm, ''), 'via', 'app'));
  elsif p_authorize is false then
    cur := cur || jsonb_build_object('auth', null, 'authRevokedAt', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));
  end if;
  insert into public.items (port_id, kind, id, data) values (p_port, 'boatopts', p_boat, cur)
  on conflict (port_id, kind, id) do update set data = excluded.data, updated_at = now(), updated_by = auth.uid();
  return 'ok';
end;
$$;

-- ===== Alta del propietario por enlace o QR =====
-- La oficina obtiene (o crea) el código del enlace de su puerto
create or replace function public.port_signup_code(p_port uuid) returns text
language plpgsql security definer set search_path = public as $$
declare c text;
begin
  if not public.is_office(p_port) then raise exception 'Sin permiso'; end if;
  select signup_code into c from public.ports where id = p_port;
  if c is null then
    c := substr(replace(gen_random_uuid()::text, '-', ''), 1, 16);
    update public.ports set signup_code = c where id = p_port;
  end if;
  return c;
end;
$$;

-- Nombre del puerto para la página de alta (sin cuenta)
create or replace function public.signup_port(p_code text) returns text
language sql stable security definer set search_path = public as $$
  select name from public.ports where length(p_code) >= 12 and signup_code = p_code limit 1;
$$;

-- El propietario envía su alta (sin cuenta). Queda pendiente hasta que la oficina la apruebe.
create or replace function public.submit_signup(p_code text, p_data jsonb) returns text
language plpgsql security definer set search_path = public as $$
declare pid uuid; d jsonb; k text;
begin
  select id into pid from public.ports where length(p_code) >= 12 and signup_code = p_code;
  if pid is null then return 'enlace_no_valido'; end if;
  d := '{}'::jsonb;
  foreach k in array array['boatName', 'berth', 'matricula', 'ownerName', 'email', 'phone', 'nivel'] loop
    d := d || jsonb_build_object(k, left(trim(coalesce(p_data->>k, '')), 120));
  end loop;
  if d->>'boatName' = '' or d->>'berth' = '' or d->>'ownerName' = '' or d->>'email' !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then return 'faltan_datos'; end if;
  if d->>'nivel' not in ('basica', 'completa') then d := d || '{"nivel":"basica"}'; end if;
  d := d || jsonb_build_object('authorize', d->>'nivel' = 'completa' and coalesce((p_data->>'authorize')::boolean, false),
                               'privacy', coalesce((p_data->>'privacy')::boolean, false),
                               'userId', auth.uid());
  if not (d->>'privacy')::boolean then return 'faltan_datos'; end if;
  if (select count(*) from public.signups where port_id = pid and status = 'pendiente' and created_at > now() - interval '1 hour') > 200 then return 'demasiadas'; end if;
  insert into public.signups (port_id, data) values (pid, d);
  return 'ok';
end;
$$;

-- Al entrar en la app, un propietario con el correo confirmado ve los barcos que el puerto tiene con su correo
create or replace function public.claim_owner_boats() returns int
language plpgsql security definer set search_path = public, auth as $$
declare em text; r record; n int := 0;
begin
  select lower(email::text) into em from auth.users where id = auth.uid() and email_confirmed_at is not null;
  if em is null then return 0; end if;
  for r in select i.port_id, i.id, i.data from public.items i where i.kind = 'boats' and lower(trim(i.data->>'email')) = em loop
    if not exists (select 1 from public.owner_boats o where o.user_id = auth.uid() and o.port_id = r.port_id and o.boat_id = r.id) then
      insert into public.members (user_id, port_id, role, name) values (auth.uid(), r.port_id, 'propietario', coalesce(r.data->>'owner', ''))
      on conflict (user_id, port_id) do nothing;
      insert into public.owner_boats (user_id, port_id, boat_id) values (auth.uid(), r.port_id, r.id) on conflict do nothing;
      n := n + 1;
    end if;
  end loop;
  return n;
end;
$$;

grant execute on function public.rate_report(text, int, text) to anon, authenticated;
grant execute on function public.owner_set_options(uuid, text, text, boolean) to authenticated;
grant execute on function public.port_signup_code(uuid) to authenticated;
grant execute on function public.signup_port(text) to anon, authenticated;
grant execute on function public.submit_signup(text, jsonb) to anon, authenticated;
grant execute on function public.claim_owner_boats() to authenticated;
grant select on public.ratings to authenticated;
grant select, update, delete on public.signups to authenticated;

grant execute on function public.get_report(text) to anon, authenticated;
grant execute on function public.request_quote(text) to anon, authenticated;
grant execute on function public.create_port(text) to authenticated;
grant execute on function public.add_member(uuid, text, text, text, text) to authenticated;
grant execute on function public.remove_member(uuid, uuid) to authenticated;
grant execute on function public.list_members(uuid) to authenticated;
grant execute on function public.admin_overview() to authenticated;

-- ===== Permisos explícitos de acceso por API =====
-- (necesarios si el proyecto se creó sin «Grant API access automatically»; la seguridad la siguen poniendo las políticas RLS)
grant usage on schema public to anon, authenticated;
grant select on public.ports, public.members, public.owner_boats, public.platform_admins to authenticated;
grant select, insert, update, delete on public.items to authenticated;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.is_staff(uuid) to authenticated;
grant execute on function public.is_office(uuid) to authenticated;
grant execute on function public.owns_boat(uuid, text) to authenticated;
grant execute on function public.is_owner_in(uuid) to authenticated;

-- ===== Fotos =====
-- Carpeta pública con nombres imposibles de adivinar: solo se ven con el enlace del informe.
-- Solo el personal del puerto puede subir o borrar.
insert into storage.buckets (id, name, public) values ('fotos', 'fotos', true) on conflict (id) do nothing;

drop policy if exists fotos_upload on storage.objects;
create policy fotos_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'fotos' and public.is_staff(((storage.foldername(name))[1])::uuid));

drop policy if exists fotos_delete on storage.objects;
create policy fotos_delete on storage.objects for delete to authenticated
  using (bucket_id = 'fotos' and public.is_staff(((storage.foldername(name))[1])::uuid));

-- ===== Hacerte administrador (una sola vez) =====
-- 1) Crea tu cuenta desde la app («Crear cuenta»).
-- 2) Cambia el correo de abajo por el tuyo, quita los dos guiones del principio y ejecuta solo esa línea:
-- insert into public.platform_admins (user_id) select id from auth.users where email = 'TU_CORREO_AQUI' on conflict do nothing;
