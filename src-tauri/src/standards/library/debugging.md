---
id: debugging
title: Depuración
description: Corregir la causa y no el síntoma. Reproducir, leer la evidencia, acotar, una hipótesis a la vez y dejar el test de regresión.
applies: [all]
origin: hdp
---
# Depuración

Propósito: corregir la causa, no el síntoma. Un cambio hecho sin entender la falla es una apuesta, y una apuesta que pasa esconde el defecto.

## Método

1. **Reproduce.** Consigue un comando o test que falle. Si no puedes reproducirlo, dilo; no parches a ciegas.
2. **Lee la evidencia.** El error completo, el stack, la aserción que falla y sus valores. Si la falla está en las herramientas y no en el código, arregla primero el entorno.
3. **Acota.** Divide el espacio a la mitad: último estado bueno, entrada mínima que falla, el componente que cambia el resultado.
4. **Una hipótesis.** Di qué esperas observar si es cierta. Comprueba eso, y solo eso.
5. **Corrige la causa** en el lugar donde se toma la decisión equivocada, y deja el test que la reproduce como test de regresión.

## Cuándo parar

- El mismo error después de dos arreglos distintos: tu modelo del problema está mal. Vuelve al paso 2 en vez de probar una tercera variación.
- El arreglo necesita tocar archivos fuera de lo pedido: dilo, no amplíes el alcance por tu cuenta.
- Un verificador no está disponible: eso no es un «pasó». Repórtalo como no verificado.

## Verifica

- El test que reproduce falla antes del arreglo y pasa después.
- Ningún otro check requerido empeoró.
