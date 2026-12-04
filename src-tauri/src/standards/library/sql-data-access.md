---
id: sql-data-access
title: SQL y acceso a datos
description: Consultas parametrizadas, solo las columnas necesarias, índices para los filtros, migraciones versionadas y reversibles, y transacciones del tamaño de un caso de negocio.
applies: [all]
files: ["*.sql", "*.prisma", "*migration*", "*repository*", "*Repository*"]
origin: codeflow
---
# SQL y acceso a datos

Propósito: consultas correctas, seguras y que sigan siendo rápidas cuando los datos crecen.

## Haz

- Parametriza siempre (placeholders del driver o el ORM). Nunca concatenes entrada.
- Selecciona solo las columnas que usas; pagina las listas.
- Revisa que los filtros y joins frecuentes tengan índice; agrega el índice en una migración.
- Cambia el esquema con migraciones versionadas de la herramienta del proyecto (Prisma
  migrate, Flyway, Liquibase, Alembic, TypeORM), nunca a mano en la base.
- Haz migraciones compatibles hacia atrás cuando hay despliegues graduales: agregar columna
  nullable, desplegar, rellenar, y recién después volverla obligatoria o quitar la antigua.
- Mantén las consultas en la capa de datos (repositorios) del proyecto.
- Usa una transacción por caso de negocio, corta.

## No hagas

- `SELECT *` en código de aplicación.
- Consultas dentro de loops (N+1): trae todo con una consulta o un join.
- Editar una migración ya aplicada en otro ambiente: crea una nueva.
- Borrar o renombrar columnas en uso sin plan de transición.

## Verifica

- La migración aplica y revierte en una base limpia.
- Un test cubre la consulta nueva con datos que incluyan el caso vacío y el borde.
