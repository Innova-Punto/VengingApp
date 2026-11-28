-- Limpieza profunda de máquinas.
--
-- Trabajo adicional a la ruta normal: desarmar batidores, tolvas y compresor,
-- limpiar por detrás, lavar la garrafa de agua, y revisar el estado de seis
-- componentes. Aplica a las máquinas que venden (polvo_directo y preparado);
-- las Smart Energy (tipo = 'servicio') quedan fuera.
--
-- Reutiliza el motor de checklist que ya existía para el servicio Smart Energy
-- (checklist_plantillas + checklist_items), en vez de inventar uno nuevo.

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. El motor de checklist aprende dos cosas nuevas
-- ─────────────────────────────────────────────────────────────────────────────

-- Hasta hoy solo había una plantilla activa y la pantalla de campo la buscaba
-- con `where activo` a secas. Al meter una segunda, esa consulta se volvía una
-- moneda al aire entre el checklist de Energy y el de limpieza. El tipo es lo
-- que vuelve a hacer determinista esa búsqueda.
alter table checklist_plantillas
  add column if not exists tipo text not null default 'servicio';

alter table checklist_plantillas
  drop constraint if exists checklist_plantillas_tipo_check;
alter table checklist_plantillas
  add constraint checklist_plantillas_tipo_check
  check (tipo in ('servicio', 'limpieza_profunda'));

-- Una sola plantilla activa por tipo: si hay dos, la pantalla no sabe cuál usar.
create unique index if not exists checklist_plantillas_activa_por_tipo
  on checklist_plantillas (tipo) where activo;

-- 'foto' = el punto no se da por hecho sin evidencia fotográfica.
alter table checklist_items drop constraint if exists checklist_items_tipo_check;
alter table checklist_items
  add constraint checklist_items_tipo_check
  check (tipo in ('bien_mal', 'texto', 'numero', 'foto'));

-- Un punto crítico es el que, al salir 'mal', abre incidencia solo.
alter table checklist_items
  add column if not exists critico boolean not null default false;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. La plantilla
-- ─────────────────────────────────────────────────────────────────────────────

insert into checklist_plantillas (nombre, version, activo, tipo, notas)
values (
  'Limpieza profunda',
  1,
  true,
  'limpieza_profunda',
  'Limpieza profunda de máquina. Adicional a la ruta normal. No aplica a Smart Energy.'
)
on conflict do nothing;

insert into checklist_items (plantilla_id, seccion, orden, nombre, tipo, obligatorio, critico)
select p.id, v.seccion, v.orden, v.nombre, v.tipo, v.obligatorio, v.critico
from checklist_plantillas p
cross join (values
  -- Evidencia fotográfica: sin foto no cuenta como hecha.
  ('Limpieza',  10, 'Batidores desarmados y limpios por atrás',          'foto',     true,  false),
  ('Limpieza',  20, 'Tolvas desarmadas y limpieza atrás de los motores', 'foto',     true,  false),
  ('Limpieza',  30, 'Compresor retirado y limpio',                       'foto',     true,  false),
  ('Limpieza',  40, 'Garrafa de agua limpia',                            'foto',     true,  false),
  -- Estado de los componentes.
  ('Condición', 50, 'Soportes de batidor en buen estado',                'bien_mal', true,  false),
  ('Condición', 55, 'Soportes de batidor dañados (cuántos)',             'numero',   false, false),
  ('Condición', 60, 'Motores de batidor funcionando',                    'bien_mal', true,  false),
  ('Condición', 70, 'Empaques en buen estado',                           'bien_mal', true,  false),
  ('Condición', 80, 'Compresor funcionando',                             'bien_mal', true,  true),
  ('Condición', 90, 'Pantalla táctil funcionando',                       'bien_mal', true,  true),
  ('Condición', 100, 'Dispositivo de cobro funcionando',                 'bien_mal', true,  true)
) as v(seccion, orden, nombre, tipo, obligatorio, critico)
where p.tipo = 'limpieza_profunda' and p.version = 1
  and not exists (
    select 1 from checklist_items ci
    where ci.plantilla_id = p.id and ci.orden = v.orden
  );

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. La máquina recuerda su última limpieza
-- ─────────────────────────────────────────────────────────────────────────────

-- La bandera la prende Mariana a mano, igual que `requiere_pesaje`. El agente
-- no la escribe: él decide a quién mandar leyendo la fecha de la última.
alter table maquinas
  add column if not exists limpieza_profunda_pendiente boolean not null default false,
  add column if not exists ultima_limpieza_profunda_at timestamptz;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. La limpieza
-- ─────────────────────────────────────────────────────────────────────────────

create sequence if not exists limpiezas_profundas_folio_seq;

create table if not exists limpiezas_profundas (
  id              uuid primary key default gen_random_uuid(),
  folio           text unique,
  check_in_id     uuid not null references check_ins(id) on delete restrict,
  asignacion_id   uuid not null references asignaciones_diarias(id) on delete restrict,
  maquina_id      uuid not null references maquinas(id) on delete restrict,
  plantilla_id    uuid not null references checklist_plantillas(id) on delete restrict,
  operador_id     uuid not null references profiles(id) on delete restrict,
  fecha           timestamptz not null default now(),
  -- 'completada' = se hizo y hay evidencia. 'diferida' = el operador la dejó
  -- pendiente y dijo por qué; la máquina sigue debiendo la limpieza.
  estado          text not null default 'completada',
  motivo_diferida text,
  observaciones   text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint limpiezas_profundas_estado_check
    check (estado in ('completada', 'diferida')),
  -- Diferir sin decir por qué no deja rastro de nada.
  constraint limpiezas_profundas_motivo_valido
    check (estado <> 'diferida' or nullif(btrim(motivo_diferida), '') is not null)
);

-- Una limpieza por visita. No es la regla de "una por jornada" (ésa la aplica
-- el agente al planear): es evitar el doble guardado del mismo formulario.
create unique index if not exists limpiezas_profundas_check_in_unico
  on limpiezas_profundas (check_in_id);

create index if not exists limpiezas_profundas_maquina_fecha
  on limpiezas_profundas (maquina_id, fecha desc);

create table if not exists limpieza_respuestas (
  id          uuid primary key default gen_random_uuid(),
  limpieza_id uuid not null references limpiezas_profundas(id) on delete cascade,
  item_id     uuid not null references checklist_items(id) on delete restrict,
  estado      text,
  descripcion text,
  foto_url    text,
  valor       text,
  created_at  timestamptz not null default now(),
  constraint limpieza_respuestas_estado_check
    check (estado is null or estado in ('bien', 'mal', 'na', 'hecho')),
  unique (limpieza_id, item_id)
);

create or replace trigger set_updated_at_limpiezas_profundas
  before update on limpiezas_profundas
  for each row execute function set_updated_at();

create or replace function set_folio_limpieza_profunda()
returns trigger language plpgsql as $$
begin
  if new.folio is null then
    new.folio := 'LIM-' || lpad(nextval('limpiezas_profundas_folio_seq')::text, 6, '0');
  end if;
  return new;
end $$;

create or replace trigger set_folio_limpieza_profunda
  before insert on limpiezas_profundas
  for each row execute function set_folio_limpieza_profunda();

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. Al completarse, la máquina deja de deberla
-- ─────────────────────────────────────────────────────────────────────────────

create or replace function limpieza_profunda_actualiza_maquina()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.estado = 'completada' then
    update maquinas
       set limpieza_profunda_pendiente = false,
           ultima_limpieza_profunda_at = new.fecha
     where id = new.maquina_id;
  end if;
  return new;
end $$;

create or replace trigger limpieza_profunda_actualiza_maquina
  after insert on limpiezas_profundas
  for each row execute function limpieza_profunda_actualiza_maquina();

-- ─────────────────────────────────────────────────────────────────────────────
-- 6. Un punto crítico en 'mal' abre incidencia solo
-- ─────────────────────────────────────────────────────────────────────────────

create or replace function limpieza_respuesta_abre_incidencia()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_item   record;
  v_limp   record;
  v_tipo   incidencia_tipo;
begin
  if new.estado is distinct from 'mal' then
    return new;
  end if;

  select nombre, critico into v_item from checklist_items where id = new.item_id;
  if not found or not v_item.critico then
    return new;
  end if;

  select maquina_id, operador_id, check_in_id, folio
    into v_limp
    from limpiezas_profundas where id = new.limpieza_id;

  v_tipo := case
    when v_item.nombre ilike '%compresor%' then 'falla_compresor'::incidencia_tipo
    when v_item.nombre ilike '%pantalla%'  then 'falla_pantalla'::incidencia_tipo
    else 'falla_dispositivo_cobro'::incidencia_tipo
  end;

  insert into incidencias (
    tipo, severidad, maquina_id, operador_id, check_in_id, descripcion, foto_url
  ) values (
    v_tipo,
    'alta',
    v_limp.maquina_id,
    v_limp.operador_id,
    v_limp.check_in_id,
    'Limpieza profunda ' || v_limp.folio || ' — ' || v_item.nombre || ': ' ||
      coalesce(nullif(btrim(new.descripcion), ''), 'reportado como MAL sin descripción'),
    new.foto_url
  );

  return new;
end $$;

create or replace trigger limpieza_respuesta_abre_incidencia
  after insert on limpieza_respuestas
  for each row execute function limpieza_respuesta_abre_incidencia();

-- ─────────────────────────────────────────────────────────────────────────────
-- 7. RLS
-- ─────────────────────────────────────────────────────────────────────────────

alter table limpiezas_profundas enable row level security;
alter table limpieza_respuestas enable row level security;

-- A propósito sin lectura para el rol `cliente`: la limpieza profunda es
-- operación interna y no hay por qué enseñarle al cliente el estado de los
-- componentes de su máquina.
drop policy if exists limpiezas_profundas_read on limpiezas_profundas;
create policy limpiezas_profundas_read on limpiezas_profundas
  for select using (
    user_has_role('admin') or user_has_role('direccion')
    or user_has_role('planeador') or user_has_role('almacen')
    or operador_id = auth.uid()
  );

drop policy if exists limpiezas_profundas_insert on limpiezas_profundas;
create policy limpiezas_profundas_insert on limpiezas_profundas
  for insert with check (
    operador_id = auth.uid() or user_has_role('admin') or user_has_role('direccion')
  );

drop policy if exists limpieza_respuestas_read on limpieza_respuestas;
create policy limpieza_respuestas_read on limpieza_respuestas
  for select using (
    exists (
      select 1 from limpiezas_profundas l
      where l.id = limpieza_respuestas.limpieza_id
        and (
          user_has_role('admin') or user_has_role('direccion')
          or user_has_role('planeador') or user_has_role('almacen')
          or l.operador_id = auth.uid()
        )
    )
  );

drop policy if exists limpieza_respuestas_insert on limpieza_respuestas;
create policy limpieza_respuestas_insert on limpieza_respuestas
  for insert with check (
    exists (
      select 1 from limpiezas_profundas l
      where l.id = limpieza_respuestas.limpieza_id
        and (
          l.operador_id = auth.uid()
          or user_has_role('admin') or user_has_role('direccion')
        )
    )
  );

-- ─────────────────────────────────────────────────────────────────────────────
-- 8. Storage
-- ─────────────────────────────────────────────────────────────────────────────

insert into storage.buckets (id, name, public)
values ('evidencias-limpieza', 'evidencias-limpieza', false)
on conflict (id) do nothing;

drop policy if exists evidencias_limpieza_insert on storage.objects;
create policy evidencias_limpieza_insert on storage.objects
  for insert with check (bucket_id = 'evidencias-limpieza');

drop policy if exists evidencias_limpieza_select on storage.objects;
create policy evidencias_limpieza_select on storage.objects
  for select using (
    bucket_id = 'evidencias-limpieza' and user_es_interno()
  );

drop policy if exists evidencias_limpieza_update on storage.objects;
create policy evidencias_limpieza_update on storage.objects
  for update using (bucket_id = 'evidencias-limpieza');

-- ─────────────────────────────────────────────────────────────────────────────
-- 9. La vista que mira Mariana
-- ─────────────────────────────────────────────────────────────────────────────

create or replace view v_limpieza_profunda_maquinas
with (security_invoker = true) as
select
  m.id                     as maquina_id,
  m.serie,
  m.alias,
  m.tipo,
  u.nombre                 as ubicacion,
  c.nombre                 as cliente,
  m.limpieza_profunda_pendiente,
  m.ultima_limpieza_profunda_at,
  case
    when m.ultima_limpieza_profunda_at is null then null
    else (current_date - (m.ultima_limpieza_profunda_at at time zone 'America/Mexico_City')::date)
  end                      as dias_desde_limpieza,
  -- Vencida = nunca se le hizo, o ya pasó de 30 días.
  (
    m.ultima_limpieza_profunda_at is null
    or m.ultima_limpieza_profunda_at < now() - interval '30 days'
  )                        as vencida,
  l.folio                  as ultimo_folio,
  l.operador_id            as ultimo_operador_id,
  p.full_name              as ultimo_operador
from maquinas m
join ubicaciones u on u.id = m.ubicacion_id
left join clientes c on c.id = u.cliente_id
left join lateral (
  select folio, operador_id
  from limpiezas_profundas lp
  where lp.maquina_id = m.id and lp.estado = 'completada'
  order by lp.fecha desc
  limit 1
) l on true
left join profiles p on p.id = l.operador_id
where m.activo and m.tipo <> 'servicio';

comment on view v_limpieza_profunda_maquinas is
  'Estado de limpieza profunda por máquina, para planeación. Excluye Smart Energy.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 10. El RPC que escribe la limpieza
-- ─────────────────────────────────────────────────────────────────────────────
--
-- A diferencia de `op_registrar_servicio`, este NO cierra el check-in: la
-- limpieza profunda es trabajo adicional dentro de una visita normal, y la
-- visita se cierra después con su llenado o su cierre sin llenado.

create or replace function op_registrar_limpieza_profunda(
  p_check_in_id     uuid,
  p_plantilla_id    uuid,
  p_respuestas      jsonb default '[]'::jsonb,
  p_observaciones   text default null,
  p_diferida        boolean default false,
  p_motivo_diferida text default null
) returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_uid         uuid := auth.uid();
  v_maquina_id  uuid;
  v_operador_id uuid;
  v_tipo        text;
  v_limpieza_id uuid;
  v_r           jsonb;
  v_item        record;
  v_estado      text;
  v_descripcion text;
  v_foto        text;
  v_faltan      text;
begin
  if v_uid is null then
    raise exception 'No autenticado';
  end if;

  select ci.maquina_id, ci.operador_id, m.tipo
    into v_maquina_id, v_operador_id, v_tipo
    from public.check_ins ci
    join public.maquinas m on m.id = ci.maquina_id
   where ci.id = p_check_in_id;

  if v_maquina_id is null then
    raise exception 'Check-in no encontrado';
  end if;
  if v_operador_id <> v_uid
     and not (user_has_role('admin'::app_role) or user_has_role('direccion'::app_role)) then
    raise exception 'No autorizado para este check-in';
  end if;
  if v_tipo = 'servicio' then
    raise exception 'Las máquinas Smart Energy no llevan limpieza profunda';
  end if;
  if exists (select 1 from public.limpiezas_profundas where check_in_id = p_check_in_id) then
    raise exception 'Esta visita ya tiene una limpieza profunda registrada';
  end if;

  if coalesce(p_diferida, false) then
    if nullif(btrim(coalesce(p_motivo_diferida, '')), '') is null then
      raise exception 'Para diferir la limpieza hay que decir por qué';
    end if;

    insert into public.limpiezas_profundas (
      check_in_id, asignacion_id, maquina_id, plantilla_id, operador_id,
      estado, motivo_diferida, observaciones
    )
    select p_check_in_id, ci.asignacion_id, v_maquina_id, p_plantilla_id, v_operador_id,
           'diferida', btrim(p_motivo_diferida), nullif(btrim(coalesce(p_observaciones,'')), '')
      from public.check_ins ci where ci.id = p_check_in_id
    returning id into v_limpieza_id;

    return v_limpieza_id;
  end if;

  -- Completada: todo punto obligatorio tiene que venir contestado, y los de
  -- tipo 'foto' con su foto. Se revisa antes de escribir nada.
  select string_agg(ci.seccion || ' · ' || ci.nombre, '; ' order by ci.orden)
    into v_faltan
    from public.checklist_items ci
   where ci.plantilla_id = p_plantilla_id
     and ci.obligatorio
     and not exists (
       select 1 from jsonb_array_elements(p_respuestas) r
        where (r->>'item_id')::uuid = ci.id
          and case ci.tipo
                when 'foto' then nullif(r->>'foto_url', '') is not null
                else r->>'estado' in ('bien', 'mal', 'na')
              end
     );

  if v_faltan is not null then
    raise exception 'Faltan puntos de la limpieza: %', v_faltan;
  end if;

  insert into public.limpiezas_profundas (
    check_in_id, asignacion_id, maquina_id, plantilla_id, operador_id,
    estado, observaciones
  )
  select p_check_in_id, ci.asignacion_id, v_maquina_id, p_plantilla_id, v_operador_id,
         'completada', nullif(btrim(coalesce(p_observaciones,'')), '')
    from public.check_ins ci where ci.id = p_check_in_id
  returning id into v_limpieza_id;

  for v_r in select * from jsonb_array_elements(p_respuestas)
  loop
    select id, tipo, nombre into v_item
      from public.checklist_items
     where id = (v_r->>'item_id')::uuid and plantilla_id = p_plantilla_id;
    if not found then
      raise exception 'El punto % no pertenece a esta plantilla', v_r->>'item_id';
    end if;

    v_estado      := nullif(v_r->>'estado', '');
    v_descripcion := nullif(btrim(coalesce(v_r->>'descripcion', '')), '');
    v_foto        := nullif(v_r->>'foto_url', '');

    if v_item.tipo = 'foto' then
      -- La foto ES la respuesta; el estado se normaliza para que las consultas
      -- no tengan que distinguir entre tipos de punto.
      v_estado := 'hecho';
    else
      if v_estado is not null and v_estado not in ('bien', 'mal', 'na') then
        raise exception 'Estado inválido en "%": %', v_item.nombre, v_estado;
      end if;
      if v_estado = 'mal' and v_descripcion is null then
        raise exception 'El punto "%" está marcado MAL y necesita descripción', v_item.nombre;
      end if;
    end if;

    insert into public.limpieza_respuestas (
      limpieza_id, item_id, estado, descripcion, foto_url, valor
    ) values (
      v_limpieza_id, v_item.id, v_estado, v_descripcion, v_foto,
      nullif(v_r->>'valor', '')
    );
  end loop;

  return v_limpieza_id;
end $$;

grant execute on function op_registrar_limpieza_profunda(uuid, uuid, jsonb, text, boolean, text)
  to authenticated;
