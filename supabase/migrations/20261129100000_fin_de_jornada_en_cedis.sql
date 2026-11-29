-- Fin de jornada con regreso al CEDIS.
--
-- Hasta hoy la jornada tenía arranque (`hora_inicio`, con GPS) pero no cierre.
-- El resultado es que no existe la jornada real en ningún lado: para medirla
-- había que usar el primer check-in y el último check-out, que mide de la
-- primera máquina a la última y deja fuera el CEDIS y los dos traslados.
--
-- Eso no es un detalle de reportes. En el análisis de octubre-noviembre la
-- diferencia era grande: Jorge aparecía arrancando a las 10:26 (primer
-- check-in) cuando en realidad le daba iniciar a las 9:35. Sin cierre no se
-- puede decir cuánto dura el día, y cualquier conversación sobre jornada se
-- vuelve opinión.
--
-- Desde ahora todos regresan al CEDIS al terminar y lo marcan ahí. El GPS del
-- cierre se compara contra el CEDIS y la distancia se guarda: no para
-- bloquear a nadie —un GPS que falla no puede dejar a alguien sin cerrar su
-- día— sino para que un cierre lejos del CEDIS tenga que explicarse y quede
-- por escrito.

alter table jornadas
  add column if not exists hora_fin timestamptz,
  add column if not exists lat_fin numeric,
  add column if not exists lng_fin numeric,
  add column if not exists metros_cedis_fin integer,
  add column if not exists fin_motivo_lejos text;

comment on column jornadas.metros_cedis_fin is
  'Distancia en metros entre donde se cerró la jornada y el CEDIS. Null = se cerró sin GPS.';
comment on column jornadas.fin_motivo_lejos is
  'Por qué el cierre no fue en el CEDIS. Obligatorio si hubo GPS y quedó fuera del radio, o si no hubo GPS.';

-- Radio dentro del cual se considera que el cierre fue en el CEDIS.
-- 500 m es holgado a propósito: el GPS de un celular en la ciudad se va
-- fácilmente 100 m, y un falso positivo aquí significa pedirle una
-- explicación a alguien que sí regresó.
insert into config_global (clave, valor, tipo_dato, descripcion)
select 'jornada_radio_cedis_m', '500', 'numero',
       'Radio en metros para dar por bueno que la jornada se cerró en el CEDIS.'
where not exists (
  select 1 from config_global c
   where c.clave = 'jornada_radio_cedis_m' and c.vigente_hasta is null
);

-- ─────────────────────────────────────────────────────────────────────────────
-- El RPC que cierra la jornada
-- ─────────────────────────────────────────────────────────────────────────────
--
-- A propósito NO toca el estado de la asignación. Cerrar la jornada es
-- registrar que el operador terminó y volvió; si la ruta quedó completa o
-- incompleta es otra cosa, con su propio flujo (`op_cerrar_jornada_incompleta`)
-- y sus propias consecuencias en devoluciones. Mezclarlas aquí convertiría un
-- botón de "ya terminé" en algo que genera devoluciones por sorpresa.

create or replace function op_cerrar_jornada(
  p_asignacion_id uuid,
  p_lat           numeric default null,
  p_lng           numeric default null,
  p_motivo_lejos  text default null
) returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_uid        uuid := auth.uid();
  v_jornada    record;
  v_operador   uuid;
  v_cedis      record;
  v_metros     integer;
  v_radio      integer;
  v_motivo     text := nullif(btrim(coalesce(p_motivo_lejos, '')), '');
begin
  if v_uid is null then raise exception 'No autenticado'; end if;

  select j.id, j.hora_fin, j.operador_id
    into v_jornada
    from public.jornadas j
   where j.asignacion_id = p_asignacion_id and j.cancelada_at is null;

  if v_jornada.id is null then
    raise exception 'Esta asignación no tiene jornada iniciada.';
  end if;
  if v_jornada.hora_fin is not null then
    raise exception 'Esta jornada ya se cerró.';
  end if;

  v_operador := v_jornada.operador_id;
  if v_operador <> v_uid
     and not (user_has_role('admin'::app_role) or user_has_role('direccion'::app_role)) then
    raise exception 'No autorizado para esta jornada';
  end if;

  select lat, lng into v_cedis from public.centros_distribucion where activo limit 1;

  select coalesce(valor::integer, 500) into v_radio
    from public.config_global
   where clave = 'jornada_radio_cedis_m' and vigente_hasta is null
   limit 1;
  v_radio := coalesce(v_radio, 500);

  if p_lat is not null and p_lng is not null and v_cedis.lat is not null then
    v_metros := round(
      2 * 6371000 * asin(sqrt(
        power(sin(radians(p_lat - v_cedis.lat) / 2), 2)
        + cos(radians(v_cedis.lat)) * cos(radians(p_lat))
          * power(sin(radians(p_lng - v_cedis.lng) / 2), 2)
      ))
    );
  end if;

  -- Sin GPS tampoco se puede dar por bueno el regreso: se pide explicación
  -- igual. Si no, apagar la ubicación se vuelve la forma de saltarse la regla.
  if (v_metros is null or v_metros > v_radio) and v_motivo is null then
    raise exception
      'El cierre no fue en el CEDIS (%). Escribe por qué antes de cerrar la jornada.',
      case when v_metros is null then 'sin ubicación'
           else v_metros::text || ' m de distancia' end;
  end if;

  update public.jornadas
     set hora_fin = now(),
         lat_fin = p_lat,
         lng_fin = p_lng,
         metros_cedis_fin = v_metros,
         fin_motivo_lejos = case when v_metros is null or v_metros > v_radio
                                 then v_motivo else null end,
         hora_ultima_actividad = now()
   where id = v_jornada.id;

  return v_jornada.id;
end $$;

grant execute on function op_cerrar_jornada(uuid, numeric, numeric, text) to authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- La jornada real, para dirección
-- ─────────────────────────────────────────────────────────────────────────────
--
-- Es la vista que vuelve medible lo que antes era opinión. `horas_jornada` es
-- de inicio a fin de verdad; `horas_entre_maquinas` es lo que se medía antes,
-- y se deja al lado justo para ver cuánto se estaba dejando fuera.

create or replace view v_jornada_real
with (security_invoker = true) as
select
  j.id                     as jornada_id,
  a.fecha,
  j.operador_id,
  p.full_name              as operador,
  j.hora_inicio,
  j.hora_fin,
  j.metros_cedis_fin,
  j.fin_motivo_lejos,
  case when j.hora_fin is null then null
       else round(extract(epoch from (j.hora_fin - j.hora_inicio)) / 3600.0, 2)
  end                      as horas_jornada,
  c.primer_checkin,
  c.ultimo_checkout,
  case when c.ultimo_checkout is null then null
       else round(extract(epoch from (c.ultimo_checkout - c.primer_checkin)) / 3600.0, 2)
  end                      as horas_entre_maquinas,
  case when c.primer_checkin is null then null
       else round(extract(epoch from (c.primer_checkin - j.hora_inicio)) / 60.0)
  end                      as min_cedis_a_primera,
  case when j.hora_fin is null or c.ultimo_checkout is null then null
       else round(extract(epoch from (j.hora_fin - c.ultimo_checkout)) / 60.0)
  end                      as min_ultima_a_cedis,
  c.maquinas
from jornadas j
join asignaciones_diarias a on a.id = j.asignacion_id
left join profiles p on p.id = j.operador_id
left join lateral (
  select min(ci.fecha_entrada) as primer_checkin,
         max(ci.fecha_salida)  as ultimo_checkout,
         count(distinct ci.maquina_id) as maquinas
  from check_ins ci where ci.asignacion_id = j.asignacion_id
) c on true
where j.cancelada_at is null;

comment on view v_jornada_real is
  'Jornada de inicio a fin contra la ventana entre máquinas, para ver cuánto queda fuera de la medición vieja.';

-- ─────────────────────────────────────────────────────────────────────────────
-- Todos regresan al CEDIS
-- ─────────────────────────────────────────────────────────────────────────────
--
-- Las motos venían en false, así que el optimizador nunca les cobraba el
-- regreso y sus rutas daban más cortas de lo que eran. El catálogo se alinea
-- con la regla nueva; el optimizador además la aplica en código, para que
-- editar un vehículo no pueda tirar la política sin que nadie se entere.

update vehiculos set regresa_a_resguardo = true where not regresa_a_resguardo;

comment on column vehiculos.regresa_a_resguardo is
  'Histórico. Desde el 29-nov-2026 el ruteo asume que TODOS regresan al CEDIS y no lee esta columna.';
