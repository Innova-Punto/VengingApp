-- Salvador entra al catálogo de ruteo, pero sin venir palomeado.
--
-- Dos cosas distintas que hasta hoy la pantalla confundía en una sola:
--
--   1. Quién PUEDE salir a ruta  → está en el catálogo y aparece en la lista.
--   2. Quién SALE normalmente    → viene pre-marcado al abrir la pantalla.
--
-- Mientras el equipo fue fijo daban lo mismo. Dejaron de darlo en cuanto hubo
-- gente de apoyo: Salvador (operaciones@) cubrió 6 de los últimos 45 días —21
-- visitas en los últimos 10— pero no es ruta diaria. Si entra pre-marcado,
-- planeación tiene que acordarse de desmarcarlo todos los días, y el día que
-- se le olvide el agente arma una ruta para alguien que no va a salir. Es el
-- mismo problema que teníamos con Jorge y Memo, por la puerta de al lado.
--
-- Por eso la columna: aparece siempre, se palomea solo si es su rutina.

alter table operadores_ruteo
  add column if not exists incluir_por_default boolean not null default true;

comment on column operadores_ruteo.incluir_por_default is
  'Si viene pre-marcado en la pantalla de capacidad. false = sale a ruta solo cuando planeación lo decide (apoyo, no ruta diaria).';

-- Salvador: operador, no supervisor.
--
-- Lo que hace en campo es trabajo de ruta: 14 llenados en 26 visitas (54%,
-- contra 60% de Jonathan), cero incidencias y cero pesajes en 45 días. No es
-- el patrón del supervisor, que existe para lo que una moto no puede resolver.
--
-- Techo de 9 como los demás operadores, y no uno más bajo: su promedio de 4.3
-- paradas al día refleja que trabaja días parciales, no que sea lento. Medido
-- entre nov y dic-2026 sobre 32 visitas con medición, tarda 23.6 min en sitio
-- (mediana 16.7) contra 25.6 de Jonathan — es de los más rápidos del equipo.
-- Las horas del día las fija planeación en la pantalla, y el techo se reescala
-- solo con ellas, así que ponerle además un techo bajo lo castigaría dos veces.
--
-- MOTO-2 queda libre con la salida de Jorge. Es un default, no una atadura:
-- la pantalla deja cambiarlo por corrida.

insert into operadores_ruteo (
  operador_id, puesto, vehiculo_id, max_paradas, max_paradas_sabado,
  min_en_sitio_estimado, activo, incluir_por_default
)
select p.id, 'operador', v.id, 9, 5, 24, true, false
from profiles p
cross join lateral (
  select id from vehiculos where identificador = 'MOTO-2' and activo limit 1
) v
where p.email = 'operaciones@innovaypunto.com'
  and not exists (
    select 1 from operadores_ruteo o where o.operador_id = p.id
  );

-- Si ya existía la fila (desactivada en algún momento), se reactiva sin
-- duplicarla: la tabla no tiene unique en operador_id y un insert ciego
-- dejaría dos filas del mismo operador, que es exactamente como el agente
-- acabaría armándole dos rutas el mismo día.
update operadores_ruteo o
   set activo = true,
       puesto = 'operador',
       incluir_por_default = false
  from profiles p
 where p.id = o.operador_id
   and p.email = 'operaciones@innovaypunto.com'
   and not o.activo;
