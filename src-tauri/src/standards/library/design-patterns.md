---
id: design-patterns
title: Patrones de diseño, cuándo sí y cuándo no
description: Usar un patrón cuando resuelve un problema presente (variación real, creación compleja, integración), nunca por anticipado. Los más útiles y sus señales.
applies: [all]
origin: codeflow
---
# Patrones de diseño, cuándo sí y cuándo no

Propósito: que un patrón resuelva un problema que existe hoy en el código. Un patrón sin
problema es solo indirección.

## Cuándo sí

- **Strategy**: hay dos o más variantes reales de un algoritmo que se eligen en tiempo de
  ejecución (un `switch` por tipo que se repite en varios lugares).
- **Factory**: crear el objeto requiere decisiones o pasos que no deben repetirse en cada
  llamada.
- **Adapter**: integrar una librería o servicio externo detrás de la interfaz que el dominio
  necesita, para poder cambiarlo o simularlo en tests.
- **Repository**: separar el acceso a datos de las reglas, si el proyecto ya lo usa.
- **Decorator / middleware / interceptor**: agregar comportamiento transversal (logs,
  caché, reintentos, autorización) sin tocar cada función.
- **Observer / eventos**: varios módulos reaccionan a un hecho sin que quien lo produce los conozca.
- **Builder**: un objeto con muchos campos opcionales y reglas de validación al construirlo.

## Cuándo no

- Para una sola implementación, «por si mañana hay otra».
- Singleton para compartir estado: usa la inyección de dependencias del framework.
- Herencia para reutilizar código: prefiere composición.
- Capas de abstracción sobre el framework que ya abstrae (un `BaseService` genérico sobre el ORM).

## Haz

- Usa los patrones que el repositorio ya usa, con sus mismos nombres.
- Nombra la clase por su rol en el dominio (`TarifaPorConvenio`), no solo por el patrón (`StrategyImpl2`).

## Verifica

- Puedes señalar las dos o más variantes concretas que justifican el patrón.
- Quitar el patrón haría el código más repetido o más acoplado, no solo más corto.
