---
id: python
title: Python
description: Código pythonico y tipado. Type hints, estructura de paquetes, entornos y dependencias del proyecto, excepciones específicas, context managers y pytest.
applies: [python]
files: ["*.py"]
origin: codeflow
---
# Python

Propósito: código claro, tipado y fácil de probar, que respete cómo el proyecto organiza
paquetes, dependencias y herramientas.

## Haz

- Type hints en funciones públicas; usa `dataclass`, `TypedDict` o Pydantic para estructuras.
- Sigue la estructura de paquetes existente (`src/<paquete>/`, módulos por dominio) e imports
  absolutos desde el paquete.
- Gestiona dependencias con la herramienta del proyecto (uv, poetry, pip-tools) y su archivo
  (`pyproject.toml`, `requirements*.txt`).
- Lanza y captura excepciones específicas; usa `with` para archivos, conexiones y locks.
- Usa `logging` con un logger por módulo (`logging.getLogger(__name__)`), no `print`.
- Configuración desde variables de entorno o el sistema de settings del proyecto.
- Tests con pytest: fixtures para preparar, `parametrize` para bordes, en la carpeta `tests/`
  con la misma estructura del paquete.
- Respeta el formateador y linter del proyecto (ruff, black, mypy).

## No hagas

- `except:` o `except Exception:` que se traga el error.
- Argumentos por defecto mutables (`def f(x=[])`).
- `from modulo import *`.
- Lógica al nivel del módulo que corre al importarlo (salvo constantes).

## Verifica

- `pytest` y el type checker del proyecto pasan.
- Hay un test para el caso de error y para los bordes.
