-- Al aceptar la propuesta del agente, la parada marcada con limpieza profunda
-- deja la bandera prendida en la máquina.
--
-- Ése es el único puente entre lo que decide el agente y lo que ve el operador
-- en campo: la PWA lee `maquinas.limpieza_profunda_pendiente`, no el plan.
-- Sin esta línea el agente podría proponer limpiezas toda la vida y al
-- operador no le aparecería ninguna — el mismo error que ya nos costó las
-- Smart Energy el 11 de noviembre.
--
-- Se reescribe la función completa a propósito: dejarla a medias en el archivo
-- es lo que rompía la reconstrucción desde cero.

create or replace function aceptar_propuesta_ruteo(p_propuesta_id uuid)
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_uid      uuid := auth.uid();
  v_prop     record;
  v_ruta     jsonb;
  v_parada   jsonb;
  v_ruta_id  uuid;
  v_nombre   text;
  v_asig_id  uuid;
  v_maquinas uuid[];
  v_creadas  int := 0;
  v_choques  text[] := '{}';
  v_choque   record;
  v_srv      uuid;
begin
  if v_uid is null then raise exception 'No autenticado'; end if;
  if not (user_has_role('admin'::app_role)
          or user_has_role('direccion'::app_role)
          or user_has_role('planeador'::app_role)) then
    raise exception 'Solo admin, dirección o planeación pueden aceptar propuestas.';
  end if;

  select id, fecha, estado, plan into v_prop
    from public.propuestas_ruteo where id = p_propuesta_id for update;

  if not found then raise exception 'No se encontró la propuesta.'; end if;
  if v_prop.estado <> 'generada' then
    raise exception 'Esta propuesta ya está %.', v_prop.estado;
  end if;
  if coalesce(jsonb_array_length(v_prop.plan), 0) = 0 then
    raise exception 'La propuesta no trae rutas.';
  end if;

  -- Primera pasada: detectar TODOS los choques antes de escribir nada.
  for v_ruta in select * from jsonb_array_elements(v_prop.plan) loop
    if coalesce(jsonb_array_length(v_ruta->'paradas'), 0) = 0 then continue; end if;

    select array_agg((p->>'maquina_id')::uuid)
      into v_maquinas
      from jsonb_array_elements(v_ruta->'paradas') p;

    select rm.ruta_id, r.nombre into v_ruta_id, v_nombre
      from public.ruta_maquinas rm
      join public.rutas r on r.id = rm.ruta_id
     where rm.maquina_id = any(v_maquinas) and r.activa
     group by rm.ruta_id, r.nombre
     order by count(*) desc
     limit 1;

    if v_ruta_id is null then
      raise exception 'Las máquinas de % no pertenecen a ninguna ruta activa.',
        coalesce(v_ruta->>'operador_nombre', 'uno de los operadores');
    end if;

    select r.nombre, a.estado::text as estado, p.full_name into v_choque
      from public.asignaciones_diarias a
      join public.rutas r on r.id = a.ruta_id
      left join public.profiles p on p.id = a.operador_id
     where a.fecha = v_prop.fecha and a.ruta_id = v_ruta_id
       and a.operador_id = (v_ruta->>'operador_id')::uuid
       and a.estado <> 'cancelada'
     limit 1;

    if found then
      v_choques := v_choques || format('%s (%s, %s)',
        v_choque.nombre, coalesce(v_choque.full_name, 'sin operador'), v_choque.estado);
    end if;
  end loop;

  if array_length(v_choques, 1) > 0 then
    raise exception
      'Estas rutas ya tienen asignación vigente el %: %. Cancélalas en Asignaciones y vuelve a aceptar. No se creó ninguna.',
      v_prop.fecha, array_to_string(v_choques, ' · ');
  end if;

  for v_ruta in select * from jsonb_array_elements(v_prop.plan) loop
    if coalesce(jsonb_array_length(v_ruta->'paradas'), 0) = 0 then continue; end if;

    select array_agg((p->>'maquina_id')::uuid)
      into v_maquinas
      from jsonb_array_elements(v_ruta->'paradas') p;

    select rm.ruta_id into v_ruta_id
      from public.ruta_maquinas rm
      join public.rutas r on r.id = rm.ruta_id
     where rm.maquina_id = any(v_maquinas) and r.activa
     group by rm.ruta_id
     order by count(*) desc
     limit 1;

    insert into public.asignaciones_diarias (
      fecha, ruta_id, operador_id, notas, creado_por, estado
    ) values (
      v_prop.fecha, v_ruta_id, (v_ruta->>'operador_id')::uuid,
      format('Propuesta del agente de ruteo · %s paradas · %s km · %s h estimadas',
             jsonb_array_length(v_ruta->'paradas'),
             v_ruta->>'km_total', v_ruta->>'horas_estimadas'),
      v_uid, 'planeada'
    ) returning id into v_asig_id;

    for v_parada in select * from jsonb_array_elements(v_ruta->'paradas') loop
      insert into public.asignacion_maquinas (
        asignacion_id, maquina_id, orden, orden_sugerido, justificacion, origen
      ) values (
        v_asig_id, (v_parada->>'maquina_id')::uuid,
        (v_parada->>'orden')::int, (v_parada->>'orden')::int,
        v_parada->>'motivo', 'agente'
      );

      -- Limpieza profunda: el agente la pidió, aquí se le prende a la máquina
      -- para que le aparezca al operador. Nunca se apaga desde aquí: apagarla
      -- es trabajo del trigger que corre al completarse la limpieza, o de
      -- planeación a mano.
      if coalesce((v_parada->>'limpieza_profunda')::boolean, false) then
        update public.maquinas
           set limpieza_profunda_pendiente = true
         where id = (v_parada->>'maquina_id')::uuid
           and tipo <> 'servicio';
      end if;

      -- La Smart Energy del mismo sitio entra como su propio renglón, con el
      -- mismo orden que su hermana: el operador la ve pegada en la lista y no
      -- se mueve para atenderla. Sin esto, la máquina existe en el plan pero
      -- nunca le aparece en campo — que es justo lo que pasó el 11-nov.
      v_srv := nullif(v_parada->'servicio'->>'id','')::uuid;
      if v_srv is not null
         and not exists (select 1 from public.asignacion_maquinas
                          where asignacion_id = v_asig_id and maquina_id = v_srv) then
        insert into public.asignacion_maquinas (
          asignacion_id, maquina_id, orden, orden_sugerido, justificacion, origen
        ) values (
          v_asig_id, v_srv,
          (v_parada->>'orden')::int, (v_parada->>'orden')::int,
          'Smart Energy en el mismo sitio: checklist y firma, sin moverse de la parada.',
          'agente'
        );
      end if;
    end loop;

    v_creadas := v_creadas + 1;
  end loop;

  update public.propuestas_ruteo
     set estado = 'aceptada', decidida_por = v_uid, decidida_at = now()
   where id = p_propuesta_id;

  return v_creadas;
end;
$function$;

-- Parámetros del agente. Viven en config_global para poder recalibrarlos sin
-- tocar código, igual que se hizo con los minutos en sitio.
-- Sin `on conflict`: `config_global.clave` no tiene constraint único, así que
-- la cláusula truena con 42P10 y tira la migración entera.
insert into config_global (clave, valor, tipo_dato, descripcion)
select v.clave, v.valor, 'numero', v.descripcion
from (values
  ('ruteo_min_limpieza_profunda', '45',
   'Minutos que suma la limpieza profunda encima de la parada normal.'),
  ('ruteo_dias_limpieza_profunda', '30',
   'Días máximos que una máquina puede pasar sin limpieza profunda.')
) as v(clave, valor, descripcion)
where not exists (
  select 1 from config_global c
   where c.clave = v.clave and c.vigente_hasta is null
);
