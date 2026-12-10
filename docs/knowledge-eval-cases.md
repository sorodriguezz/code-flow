# Casos de evaluación del Knowledge Engine

Escenarios que hoy **no** se resuelven y se conservan a propósito, con su comportamiento medido, para
que la iteración que los cierre tenga un número que superar. No se corrigen retocando el umbral de
relevancia.

## python-two-files — pregunta que necesita dos archivos

- Repositorio: `inventory/settings.py` define `STOCK_SYNC_RETRY_LIMIT = 3` (comentario: «retried»),
  `inventory/sync.py` la usa dos veces.
- Pregunta: «where is the retry limit set and where is it used».
- Hoy (solo palabras): encuentra `sync.py`; con el índice aislado **no** encuentra `settings.py` — el
  umbral relativo (`RELATIVE_FLOOR`) lo deja detrás del archivo que usa la constante dos veces. Con el
  índice compartido de la suite de pruebas a veces sí entra: bm25 pesa cada palabra por su rareza en
  todo el índice. Por eso la prueba solo afirma lo estable y **reporta** el resto (`--nocapture`). En
  Rust y TypeScript ambos archivos aparecen porque el comentario dice «Retry limit».
- Prueba: `knowledge::tests::eval_case_python_two_file_question_waits_for_context_expansion`.
- Lo cerrará: la expansión contextual a través del CodeMap y las dependencias (vecinos de un archivo
  encontrado: quien importa a `sync.py` o es importado por él). Cuando lo haga, medir con el índice
  aislado y fijar la expectativa; no borrar el caso.
