-- Tipos de incidencia que abre sola la limpieza profunda.
--
-- Van en su propia migración a propósito: Postgres no deja usar un valor de
-- enum en la misma transacción en que se agrega, y la migración que sigue
-- (20261128120100_limpieza_profunda.sql) los usa dentro de un trigger.
--
-- Son los tres puntos del checklist que no son un pendiente de mantenimiento
-- sino máquina caída: si el compresor, la pantalla o el dispositivo de cobro
-- no sirven, la máquina no vende y alguien tiene que enterarse hoy.

alter type incidencia_tipo add value if not exists 'falla_compresor';
alter type incidencia_tipo add value if not exists 'falla_pantalla';
alter type incidencia_tipo add value if not exists 'falla_dispositivo_cobro';
