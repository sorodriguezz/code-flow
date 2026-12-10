---
id: python
title: Python
description: Código pythonico y tipado. Type hints, estructura de paquetes, entornos y dependencias del proyecto, excepciones específicas, context managers y pytest.
applies: [python]
files: ["*.py"]
origin: codeflow
domain: languages.python
rules:
  - id: "HDP-PY-001"
    version: "1.1.0"
    severity: "MUST_NOT"
    authority: "convention"
    statement: "No uses except: desnudo ni except Exception: que se traga el error; captura excepciones específicas y maneja, registra con contexto o relanza."
    rationale: "Un except amplio oculta fallos reales (y con except: desnudo también SystemExit y KeyboardInterrupt), y el programa sigue con estado inválido."
    applies: { all: ["stack:python"], any: ["operation:error-handling"] }
    exceptions:
      - { id: "top-level-boundary", when: "es el borde de un hilo, tarea o bucle de servicio que no debe morir por un fallo aislado", requires: "registrar la excepción con traza y no capturar KeyboardInterrupt ni SystemExit" }
    related: ["HDP-ERR-001"]
    verification: { mode: "static", verifiers: ["structural:empty-catch", "check:lint", "contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://peps.python.org/pep-0008/", title: "PEP 8: Style Guide for Python Code", kind: "specification", claim: "PEP 8 pide nombrar excepciones específicas en lugar de un except: desnudo, que también captura SystemExit y KeyboardInterrupt.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "PEP 8 (leído): un except desnudo captura SystemExit y KeyboardInterrupt (equivale a BaseException); PEP 8 recomienda except Exception si hace falta. Por eso la regla solo prohíbe except Exception cuando se traga el error. Añadí excepción para el borde de bucles de servicio con registro. check:lint no demuestra." }
  - id: "HDP-PY-002"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No uses argumentos por defecto mutables (def f(x=[])); usa None y crea el valor dentro de la función."
    rationale: "El valor por defecto se evalúa una vez al definir la función y se comparte entre llamadas: las modificaciones se acumulan."
    applies: { all: ["stack:python"], any: ["file:*.py"] }
    verification: { mode: "static", verifiers: ["check:lint", "contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://docs.python.org/3/reference/compound_stmts.html", title: "Python Language Reference: Compound statements", kind: "official", claim: "Los valores por defecto se evalúan una sola vez al definir la función y, si son mutables y la función los modifica, el valor por defecto cambia.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Referencia del lenguaje Python (leída): los defaults se evalúan una vez al definir la función y los mutables acumulan cambios; el remedio con None es el documentado. Invariante correcta; en cualquier versión de Python 3." }
  - id: "HDP-PY-003"
    version: "1.1.0"
    severity: "MUST_NOT"
    authority: "convention"
    statement: "No uses from modulo import *; importa los nombres que necesitas de forma explícita."
    rationale: "El import con comodín oculta de dónde viene cada nombre y confunde a lectores y herramientas."
    applies: { all: ["stack:python"], any: ["file:*.py"] }
    exceptions:
      - { id: "public-api-republish", when: "un __init__.py reexporta la interfaz pública de un módulo interno", requires: "que defina __all__" }
    verification: { mode: "static", verifiers: ["check:lint"], coverage: "partial" }
    sources:
      - { url: "https://peps.python.org/pep-0008/", title: "PEP 8: Style Guide for Python Code", kind: "specification", claim: "PEP 8 indica que los imports con comodín deben evitarse porque oscurecen qué nombres hay en el espacio de nombres.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "PEP 8 (leído): los imports con comodín deben evitarse porque no se sabe qué nombres hay en el espacio de nombres, y admite el caso de republicar una interfaz interna como API pública. Añadí esa excepción. MUST_NOT convention proporcionado." }
  - id: "HDP-PY-004"
    version: "2.0.0"
    severity: "SHOULD_NOT"
    authority: "convention"
    statement: "Evita ejecutar lógica con efectos al importar un módulo (red, disco, procesos, estado global mutable); ponla en funciones y protege el punto de entrada. Definir constantes, loggers y registros declarativos (decoradores, app = FastAPI()) es normal."
    rationale: "Un import con efectos hace el arranque impredecible, complica los tests y puede ejecutar trabajo no deseado."
    applies: { all: ["stack:python"], any: ["file:*.py"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Importar un módulo no debe tener efectos más allá de definir nombres.", status: "policy" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "downgraded", note: "Convención de CodeFlow. Bajé a SHOULD_NOT y concreté qué efectos importan: sin matiz, la regla prohibía patrones idiomáticos (logger, decoradores de registro, crear la app). Los efectos reales (red, disco, procesos) siguen siendo lo prohibido." }
  - id: "HDP-PY-005"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Anota con type hints las funciones públicas y usa dataclass, TypedDict o Pydantic para las estructuras; el type checker del proyecto debe pasar."
    rationale: "Los tipos documentan el contrato y permiten al type checker detectar usos incorrectos antes de ejecutar."
    applies: { all: ["stack:python"], any: ["file:*.py"] }
    verification: { mode: "static", verifiers: ["check:typecheck", "check:lint"], coverage: "partial" }
    sources:
      - { url: "https://peps.python.org/pep-0484/", title: "PEP 484: Type Hints", kind: "specification", claim: "Define la sintaxis estándar de anotaciones de tipo para funciones y variables.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow; PEP 484 (leído) respalda la sintaxis de anotaciones, no la obligación de usarlas. SHOULD convention correcto. TypedDict existe desde Python 3.8; sin versión mínima fijada porque la regla no nombra construcciones de versiones recientes." }
  - id: "HDP-PY-006"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Usa with para archivos, conexiones y locks, de modo que se liberen aunque haya excepción."
    rationale: "Sin with una excepción deja el recurso abierto y se filtran descriptores o locks."
    applies: { all: ["stack:python"], any: ["operation:resource-management"] }
    related: ["HDP-ERR-004"]
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://docs.python.org/3/reference/compound_stmts.html#the-with-statement", title: "Python Language Reference: The with statement", kind: "official", claim: "with garantiza que el administrador de contexto ejecute su salida aunque el bloque falle.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Referencia del lenguaje (leída): with garantiza que __exit__ se llame si __enter__ retornó sin error. SHOULD convention correcto. Relacionada con HDP-ERR-004, que exige liberar en todos los caminos." }
  - id: "HDP-PY-007"
    version: "1.1.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Para diagnóstico y eventos usa logging con un logger por módulo (logging.getLogger(__name__)) en lugar de print, y la configuración de logging del proyecto; print es válido para la salida normal de un CLI."
    rationale: "print no tiene niveles ni destino configurable; un logger por módulo permite filtrar y rastrear el origen."
    applies: { all: ["stack:python"], any: ["operation:logging"] }
    verification: { mode: "static", verifiers: ["check:lint"], coverage: "partial" }
    sources:
      - { url: "https://docs.python.org/3/howto/logging.html", title: "Python Logging HOWTO", kind: "official", claim: "Recomienda un logger por módulo con logging.getLogger(__name__).", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Logging HOWTO (leído): recomienda logger por módulo con getLogger(__name__) y dice que print es la herramienta para la salida normal de un script de línea de comandos. Acoté la regla para no prohibir esa salida. SHOULD convention correcto." }
  - id: "HDP-PY-008"
    version: "1.1.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Escribe tests con el framework del proyecto (pytest por defecto): fixtures para preparar, parametrize para bordes y un test del caso de error, en tests/ con la estructura del paquete."
    rationale: "Los bordes y los errores concentran los defectos; parametrize los cubre sin duplicar."
    applies: { all: ["stack:python"], any: ["operation:tests", "file:**/tests/**"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    sources:
      - { url: "https://docs.pytest.org/en/stable/how-to/parametrize.html", title: "pytest: How to parametrize fixtures and test functions", kind: "official", claim: "pytest.mark.parametrize permite ejecutar una función de test con varios conjuntos de argumentos.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "corrected", note: "Convención de CodeFlow; la doc de pytest (leída) respalda parametrize. Un proyecto que ya usa unittest no debe migrar por esta regla, así que el texto dice framework del proyecto. check:unit demuestra fallos de tests, no que existan los casos de borde." }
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
