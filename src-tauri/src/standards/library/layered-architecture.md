---
id: layered-architecture
title: Arquitectura en capas
description: Cada capa con una responsabilidad y dependencias en una sola dirección. Controladores delgados, reglas en el dominio o servicios, acceso a datos en repositorios.
applies: [all]
origin: codeflow
---
# Arquitectura en capas

Propósito: que una regla de negocio viva en un solo lugar, que se pueda probar sin la base
de datos ni HTTP, y que cambiar un detalle técnico no obligue a tocar las reglas.

## Responsabilidades

- **Entrada** (controlador, handler, resolver, CLI, consumidor de cola): valida y traduce la
  entrada, llama a un caso de uso, traduce la respuesta. Sin reglas de negocio.
- **Aplicación / servicios**: orquesta un caso de uso. Abre la transacción, llama al dominio
  y a los puertos.
- **Dominio**: las reglas y los invariantes, en código simple. No conoce frameworks, HTTP ni
  la base de datos.
- **Infraestructura** (repositorios, clientes HTTP, colas, archivos): los detalles técnicos,
  detrás de la interfaz que necesita la capa de arriba.

## Haz

- Respeta la dirección: entrada → aplicación → dominio; la infraestructura implementa lo que
  piden las capas de adentro. Nunca al revés.
- Sigue las capas que el repositorio ya tiene, con sus nombres. No impongas otra arquitectura
  (hexagonal, clean, DDD) sobre una que funciona.
- Usa DTOs en los bordes. No expongas entidades de la base de datos en la API.
- Un caso de uso nuevo = un método o clase en la capa de aplicación, no lógica en el controlador.

## No hagas

- Acceder al ORM o a SQL desde un controlador.
- Importar algo de la capa de entrada desde el dominio o los servicios.
- Llamar de un módulo a los repositorios internos de otro: usa su servicio o su interfaz pública.
- Crear dependencias circulares entre módulos.

## Verifica

- El controlador o handler cambiado se lee en pocas líneas: validar, llamar, responder.
- La regla nueva se puede probar con un test unitario sin levantar la base de datos.
- No hay imports nuevos que crucen capas en la dirección prohibida.
