---
id: security
title: Seguridad
description: Entrada siempre no confiable, consultas parametrizadas, sin secretos en el código, autorización en el servidor y datos sensibles protegidos en logs y respuestas.
applies: [all]
origin: codeflow
---
# Seguridad

Propósito: que el cambio no abra una puerta. La mayoría de las vulnerabilidades son entradas
confiadas, secretos expuestos o permisos que no se revisan.

## Haz

- Trata toda entrada externa como no confiable: valida tipo, tamaño y formato en el borde.
- Usa consultas parametrizadas o el ORM. Nunca concatenes entrada en SQL, comandos de shell,
  rutas de archivo ni HTML.
- Revisa autorización en el servidor, en cada operación: que el usuario pueda hacer eso sobre
  ese recurso, no solo que esté autenticado.
- Lee secretos de variables de entorno o del gestor de secretos del proyecto.
- Escapa la salida según el contexto (HTML, atributos, URLs). En React, nada de
  `dangerouslySetInnerHTML` con datos del usuario.
- Limita lo que devuelves: solo los campos que el cliente necesita.

## No hagas

- Escribir contraseñas, tokens, connection strings o claves en el código, en tests o en logs.
- Registrar datos personales o de salud (RUT, diagnósticos, correos) en logs.
- Desactivar validaciones TLS, CORS abierto a `*` con credenciales, o `eval` de datos externos.
- Confiar en validaciones hechas solo en el frontend.
- Agregar dependencias sin revisar que estén mantenidas y sin vulnerabilidades conocidas.

## Verifica

- Hay un test que envía entrada inválida o maliciosa y ve el rechazo.
- Un usuario sin permiso recibe 403/404 en el endpoint cambiado.
- `git diff` no contiene secretos ni datos personales reales.
