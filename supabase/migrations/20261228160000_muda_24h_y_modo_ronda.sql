-- La muda sube de 12 a 24 horas.
--
-- El umbral de 12 h se fijó cuando el parque se visitaba cada 3 días y una
-- máquina callada medio día era señal de que algo pasaba. Con la capacidad de
-- hoy —2 personas para 73 máquinas— medio día sin vender deja de ser una
-- alarma útil: dispara en demasiadas, y cada falso positivo se roba una parada
-- que le hacía falta a una máquina que lleva dos semanas sin que nadie la pise.
--
-- A 24 h sigue atrapando la máquina realmente descompuesta (un gimnasio con
-- afluencia normal no pasa un día entero sin una sola venta) y deja de competir
-- con la cobertura.
--
-- Decidido por dirección el 28-dic-2026, junto con el reordenamiento de la
-- escalera: cobertura por vencer sube al nivel 3, por encima de la muda y de la
-- máquina que falla.

-- Se actualiza en sitio, no cerrando la fila vigente y abriendo otra: la tabla
-- tiene vigente_desde/vigente_hasta pero nunca se ha versionado (23 claves, 23
-- filas, 0 históricas), y varias pantallas leen con `vigente_hasta is null` +
-- maybeSingle(), que truena si un día hay dos filas vigentes de la misma clave.
update config_global
   set valor = '24'
 where clave = 'ruteo_horas_sin_venta_umbral'
   and vigente_hasta is null;

insert into audit_log (tabla, registro_id, accion, user_id, diff_jsonb)
select 'config_global', id, 'update', null,
  jsonb_build_object(
    'clave', 'ruteo_horas_sin_venta_umbral',
    'de', '12',
    'a', '24',
    'motivo', 'Con 2 operadores para 73 máquinas, 12 h de silencio dispara en demasiadas y se roba paradas que necesita la cobertura.',
    'solicitado_por', 'dirección, 28-dic-2026'
  )
from config_global
where clave = 'ruteo_horas_sin_venta_umbral' and vigente_hasta is null;

-- Qué tan atrasado viene el parque, para sugerirle el modo a planeación.
--
-- Vive como función y no como consulta en la pantalla porque la misma pregunta
-- —cuántas visitas pide el parque al día y cuántas máquinas llevan dos ciclos
-- sin que nadie las pise— la van a querer el tablero de cobertura y cualquier
-- reporte posterior. Una sola definición evita que tres pantallas den tres
-- números distintos.
--
-- `security definer` para que no dependa de las policies de quien la llama:
-- solo devuelve conteos agregados, ninguna columna de costo.

create or replace function public.ruteo_atraso_parque()
returns table (
  maquinas int,
  visitas_dia numeric,
  vencidas int,
  abandonadas int,
  peor_rondas numeric
)
language sql
security definer
set search_path = public
as $$
  with m as (
    select
      frecuencia_visita_dias f,
      extract(epoch from (now() - ultima_visita_at)) / 86400 d
    from maquinas
    where activo and tipo <> 'servicio'
  )
  select
    count(*)::int,
    round(sum(1.0 / nullif(f, 0)), 1),
    count(*) filter (where d > f)::int,
    -- Dos ciclos o más: ésas son las que el modo urgencia nunca alcanza.
    count(*) filter (where d >= 2 * f)::int,
    round(max(d / nullif(f, 0)), 1)
  from m;
$$;

comment on function public.ruteo_atraso_parque is
  'Atraso del parque en ciclos de visita: cuántas visitas pide al día, cuántas máquinas están vencidas y cuántas llevan dos ciclos o más sin que nadie las pise.';

revoke all on function public.ruteo_atraso_parque() from public, anon;
grant execute on function public.ruteo_atraso_parque() to authenticated;
