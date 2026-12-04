---
id: testing
title: Testing
description: Un test es evidencia. Falla cuando se rompe el comportamiento que nombra y sigue en verde cuando solo cambia la implementación.
applies: [all]
origin: hdp
---
# Testing

Propósito: un test es evidencia. Debe fallar cuando el comportamiento que nombra está roto, y seguir en verde cuando solo cambia la implementación.

## Haz

- Prueba el comportamiento observable a través de la interfaz pública, no la estructura privada.
- Para un defecto: primero escribe el test que lo reproduce y míralo fallar; después corrige.
- Cubre los bordes que decide el código: igual, adyacente, vacío, primero y último, desborde. Un intervalo `[inicio, fin)` necesita el caso adyacente; ahí se decide `<` contra `<=`.
- Incluye casos negativos y de falla: entrada inválida, dato faltante, una dependencia que falla.
- Cuando existan propiedades (simetría, idempotencia, ida y vuelta), compruébalas con entradas generadas y semilla reproducible.
- Mantén los tests deterministas: controla el tiempo, el azar y el orden.
- Ubica los tests donde el proyecto ya los ubica (junto al archivo o en su carpeta de tests) y con su misma convención de nombres.

## No hagas

- Borrar, saltar o debilitar un test para que un cambio pase.
- Verificar mocks que tú mismo configuraste y llamarlo cobertura.
- Agregar un test que no puede fallar.

## Verifica

- Cada criterio de aceptación tiene un test que falla si se incumple.
- Si cambias un operador de borde en el código cambiado, algún test falla.
- La suite requerida pasa sobre los archivos tal como quedaron, no sobre una versión anterior.
