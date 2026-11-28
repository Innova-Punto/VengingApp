-- Deja rastro de cuándo se tomó cada foto de la limpieza profunda.
--
-- Hace falta porque la evidencia de origen se destruye antes de subir:
-- `image-compress.ts` re-codifica la imagen en un canvas —lo que borra el
-- EXIF— y escribe `lastModified: Date.now()` en el archivo resultante. Para
-- cuando la foto llega al storage ya no se puede saber cuándo se tomó.
--
-- La app ahora lee `file.lastModified` del archivo ORIGINAL, antes de
-- comprimir, rechaza las fotos de más de 2 horas y manda ese timestamp aquí.
-- Null significa que el navegador no reportó la fecha, no que la foto sea
-- vieja: hay navegadores que no la dan y bloquear por eso dejaría al operador
-- honesto sin poder trabajar.
--
-- Esto no vuelve imposible hacer trampa —nadie puede distinguir desde el
-- servidor una foto de cámara de una del carrete—, pero sí mata el abuso que
-- importa: reusar la foto de la máquina limpia de la semana pasada.

alter table limpieza_respuestas
  add column if not exists foto_tomada_at timestamptz;

comment on column limpieza_respuestas.foto_tomada_at is
  'Fecha del archivo original en el teléfono, leída antes de comprimir. Null = el navegador no la reportó.';

-- El RPC completo, con el insert guardando foto_tomada_at.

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
      limpieza_id, item_id, estado, descripcion, foto_url, valor, foto_tomada_at
    ) values (
      v_limpieza_id, v_item.id, v_estado, v_descripcion, v_foto,
      nullif(v_r->>'valor', ''),
      nullif(v_r->>'foto_tomada_at', '')::timestamptz
    );
  end loop;

  return v_limpieza_id;
end $$;

grant execute on function op_registrar_limpieza_profunda(uuid, uuid, jsonb, text, boolean, text)
  to authenticated;
