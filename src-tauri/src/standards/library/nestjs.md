---
id: nestjs
title: NestJS
description: Módulos por funcionalidad, controladores delgados, lógica en servicios, DTOs validados, inyección de dependencias y excepciones HTTP de Nest.
applies: [nestjs]
files: ["*.ts"]
origin: codeflow
---
# NestJS

Propósito: aprovechar lo que Nest ya resuelve (módulos, inyección, pipes, guards,
excepciones) en vez de reimplementarlo, y mantener cada pieza en su lugar.

## Estructura

- Un módulo por funcionalidad: `<feature>.module.ts`, `<feature>.controller.ts`,
  `<feature>.service.ts`, `dto/`, `entities/` o lo que ya use el repositorio. Registra lo
  nuevo en su módulo.
- Respeta la estructura de carpetas existente (`src/app/modules/<feature>/...` o la que
  tenga). Usa `nest g` o las plantillas del repo si existen.

## Haz

- Controladores delgados: decoradores de ruta, DTO de entrada, llamada al servicio, respuesta.
- Lógica de negocio en servicios (o casos de uso) inyectados por constructor.
- Valida con DTOs y `ValidationPipe` (class-validator / class-transformer) o el esquema que
  use el proyecto (Zod en los bordes).
- Lanza las excepciones HTTP de Nest (`NotFoundException`, `BadRequestException`,
  `ConflictException`...) o las del proyecto; deja que el filtro global las traduzca.
- Usa `Logger` de Nest (o el del proyecto), nunca `console`.
- Configuración con `ConfigService`, no con `process.env` disperso.
- Autorización con guards; transformación transversal con interceptors.
- Acceso a datos en repositorios o en el servicio de datos que ya use el proyecto (Prisma,
  TypeORM): nunca desde el controlador.

## No hagas

- Instanciar servicios con `new`: inyéctalos.
- Importar `express` directamente salvo que el proyecto ya lo haga para algo puntual.
- Dependencias circulares entre módulos (`forwardRef` es una señal de diseño a revisar).
- Devolver entidades del ORM en la respuesta: mapea a un DTO de salida.

## Verifica

- Test unitario del servicio con sus dependencias simuladas y test e2e o de controlador para el endpoint.
- El módulo arranca: la app levanta sin errores de inyección.
