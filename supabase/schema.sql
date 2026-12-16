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
alter table public.items add constraint items_kind_check check (kind in ('settings', 'boats', 'workers', 'visits', 'incidents', 'quotes', 'prefs'));
create index if not exists items_report_token on public.items ((data->>'reportToken')) where kind = 'visits';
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
    'quoted', exists (select 1 from public.items q where q.port_id = v.port_id and q.kind = 'quotes' and q.data->>'visitId' = v.id)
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
