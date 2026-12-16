-- AMARRES · envío automático del informe por correo al propietario (Brevo, plan gratuito)
-- Requisitos (una sola vez):
--   1) Haber ejecutado schema.sql.
--   2) Guardar la clave de Brevo y el correo remitente con las dos líneas del final (bloque «CLAVES»).
-- Pegar este archivo entero en Supabase › SQL Editor › Run. Se puede ejecutar más de una vez.

create extension if not exists pg_net;

-- Registro de correos enviados (uno por informe)
create table if not exists public.mail_log (
  port_id uuid not null references public.ports(id) on delete cascade,
  visit_id text not null,
  to_email text not null,
  request_id bigint,
  created_at timestamptz not null default now(),
  primary key (port_id, visit_id)
);
alter table public.mail_log enable row level security;
drop policy if exists mail_log_read on public.mail_log;
create policy mail_log_read on public.mail_log for select using (public.is_staff(port_id));
grant select on public.mail_log to authenticated;

create or replace function public.send_report_email() returns trigger
language plpgsql security definer set search_path = public, extensions as $$
declare
  boat jsonb; port_name text; to_email text; api_key text; sender text; link text;
  issues int; subject text; html text; req bigint;
  app_url constant text := 'https://ramonmisagonzalez-bit.github.io/amarres-app/';
begin
  if new.kind <> 'visits' or new.data->>'closedAt' is null or coalesce(new.data->>'reportToken', '') = '' then return new; end if;
  if tg_op = 'UPDATE' and old.data->>'closedAt' is not null then return new; end if;
  if exists (select 1 from public.mail_log where port_id = new.port_id and visit_id = new.id) then return new; end if;

  select data into boat from public.items where port_id = new.port_id and kind = 'boats' and id = new.data->>'boatId';
  to_email := lower(trim(coalesce(boat->>'email', '')));
  if to_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then return new; end if;

  select decrypted_secret into api_key from vault.decrypted_secrets where name = 'brevo_api_key' limit 1;
  select decrypted_secret into sender from vault.decrypted_secrets where name = 'brevo_sender' limit 1;
  if api_key is null or sender is null then return new; end if;

  select name into port_name from public.ports where id = new.port_id;
  link := app_url || '#informe/' || (new.data->>'reportToken');
  select count(*) into issues from jsonb_array_elements(new.data->'points') p where p->>'state' <> 'observado';
  subject := 'Informe de revisión visual · ' || coalesce(boat->>'name', 'tu barco') || ' · ' ||
             to_char((new.data->>'date')::date, 'DD/MM/YYYY');
  html := '<div style="font-family:Arial,sans-serif;max-width:520px;color:#14202b">'
       || '<h2 style="color:#0f5c7a;margin:0 0 8px">Informe de revisión visual</h2>'
       || '<p style="margin:0 0 4px"><b>' || coalesce(boat->>'name', '') || '</b> · atraque ' || coalesce(boat->>'berth', '') || ' · ' || coalesce(port_name, '') || '</p>'
       || '<p style="margin:0 0 14px;color:#5b6b78">' || to_char((new.data->>'date')::date, 'DD/MM/YYYY') || '</p>'
       || case when issues > 0
            then '<p style="background:#fbe4e2;color:#b3261e;padding:10px;border-radius:8px">Hay ' || issues || ' punto(s) que requieren tu atención.</p>'
            else '<p style="background:#e3f4ea;color:#1d7a4f;padding:10px;border-radius:8px">Sin anomalías visibles en los puntos revisados.</p>' end
       || '<p><a href="' || link || '" style="display:inline-block;background:#0f5c7a;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:bold">Ver el informe con fotos</a></p>'
       || '<p style="font-size:12px;color:#5b6b78">Revisión visual de lo observado en esta visita. No es una inspección técnica y no garantiza la ausencia de problemas no visibles. Este enlace es personal: no lo compartas.</p></div>';

  select net.http_post(
    url := 'https://api.brevo.com/v3/smtp/email',
    headers := jsonb_build_object('api-key', api_key, 'content-type', 'application/json', 'accept', 'application/json'),
    body := jsonb_build_object(
      'sender', jsonb_build_object('email', sender, 'name', coalesce(port_name, 'AMARRES')),
      'to', jsonb_build_array(jsonb_build_object('email', to_email)),
      'subject', subject,
      'htmlContent', html)
  ) into req;

  insert into public.mail_log (port_id, visit_id, to_email, request_id) values (new.port_id, new.id, to_email, req)
  on conflict do nothing;
  return new;
exception when others then
  -- Un fallo del correo nunca debe impedir guardar la revisión
  return new;
end;
$$;

drop trigger if exists items_send_report_email on public.items;
create trigger items_send_report_email after insert or update on public.items
  for each row execute function public.send_report_email();

-- ===== CLAVES (ejecutar una sola vez, cambiando los valores) =====
-- Quita los dos guiones del principio de cada línea, pon tu clave de Brevo y tu correo remitente verificado, y ejecuta solo estas dos líneas:
-- select vault.create_secret('PEGA_AQUI_TU_CLAVE_DE_BREVO', 'brevo_api_key');
-- select vault.create_secret('tu_correo@gmail.com', 'brevo_sender');
--
-- Para comprobar los envíos: select * from public.mail_log order by created_at desc;
-- Para ver la respuesta de Brevo: select id, status_code, content from net._http_response order by created desc limit 5;
