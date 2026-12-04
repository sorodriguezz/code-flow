---
id: api-design
title: Diseño de APIs HTTP
description: Contratos estables y predecibles. Recursos y verbos correctos, códigos de estado coherentes, DTOs validados, errores uniformes y cambios compatibles.
applies: [all]
origin: codeflow
---
# Diseño de APIs HTTP

Propósito: que quien consume la API la entienda sin leer el código y que un cambio no rompa
a los clientes existentes.

## Haz

- Sigue las convenciones de rutas, nombres y versión que la API ya tiene.
- Usa los verbos por su semántica: `GET` sin efectos, `POST` crea, `PUT`/`PATCH` modifica,
  `DELETE` elimina.
- Responde con códigos coherentes: 200/201/204 éxito, 400 entrada inválida, 401 sin sesión,
  403 sin permiso, 404 no existe, 409 conflicto, 422 regla de negocio, 5xx falla nuestra.
- Valida el cuerpo, los parámetros y la query con DTOs o esquemas declarados.
- Devuelve errores con la forma uniforme que el proyecto ya usa.
- Pagina las listas que pueden crecer.
- Documenta el endpoint (OpenAPI/Swagger) si el proyecto lo hace.

## No hagas

- Cambiar el nombre o el tipo de un campo existente, ni quitarlo, sin versionar o coordinar
  con los consumidores.
- Devolver entidades de la base de datos tal cual.
- Responder 200 con un cuerpo que dice «error».

## Verifica

- Un test del endpoint cubre el caso feliz, la entrada inválida y el permiso denegado.
- El contrato (OpenAPI, tipos compartidos) refleja el cambio.
