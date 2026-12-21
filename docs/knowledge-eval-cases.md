# Casos de evaluación del Knowledge Engine

Escenarios que hoy **no** se resuelven y se conservan a propósito, con su comportamiento medido, para
que la iteración que los cierre tenga un número que superar. No se corrigen retocando el umbral de
relevancia.

## python-two-files — pregunta que necesita dos archivos (resuelto en 3.0.22, se conserva)

- Repositorio: `inventory/settings.py` define `STOCK_SYNC_RETRY_LIMIT = 3` (comentario: «retried»),
  `inventory/sync.py` la usa dos veces.
- Pregunta: «where is the retry limit set and where is it used». Límite 6.
- Índice aislado por prueba (`knowledge::index::isolate`): el número ya no depende de lo que hayan
  indexado otras pruebas.
- **Antes (solo palabras):** `["inventory/sync.py"]`, 1/2 archivos, primer acierto en 1, 202 caracteres.
- **Después (con la evidencia del mapa, `relate`):** `["inventory/sync.py", "inventory/settings.py"]`,
  2/2, primer acierto en 1, 292 caracteres. La latencia es del mismo orden (cientos de µs, debug).
- Qué se cambió: un salto por el mapa del código **ya cargado**, y solo con tres evidencias juntas: un
  import entre los dos archivos, un identificador presente en los dos pasajes indexados y que ese
  identificador nombre la pregunta. El umbral relativo no se tocó.
- Controles: sin mapa cargado, la respuesta es idéntica; una búsqueda por el identificador exacto,
  idéntica; las preguntas sin respuesta siguen vacías (`retrieval_holds_across_stacks_…`).
- Prueba: `knowledge::tests::eval_case_python_two_file_question_is_answered_with_the_code_map`.

## ts-namesake — consumidor, definición y homónimo

- `src/payments/charge.ts` importa `MAX_CHARGE_ATTEMPTS` de `./limits`; `src/legacy/charge-limits.ts`
  declara una constante con el mismo nombre que nadie importa.
- Pregunta: «where is the maximum number of charge attempts defined and where is it used». Límite 6.
- **(B) Homónimo realista:** antes 1/2 (`charge.ts`); después 2/2, la definición importada justo
  después del consumidor, y nunca el homónimo.
- **(A) Homónimo descrito con las palabras de la pregunta:** las palabras solo lo encuentran a él y el
  consumidor queda bajo el umbral. El mapa no tiene de dónde partir: la respuesta no cambia. **Límite
  conocido**, sin resolver.
- Prueba: `knowledge::tests::a_consumer_brings_its_own_definition_and_not_a_namesake`.

## bilingual — once casos en un mismo repositorio (3.0.22)

- Repositorio con Python y TypeScript, comentarios en inglés y en español, definiciones con sus
  consumidores y homónimos que nadie importa (`legado/config_antigua.py`, `src/legacy/charge-limits.ts`).
- Casos: descriptivos (definición + consumidor), identificador exacto, implementación y consumidor,
  en inglés y en español. Límite 6, mapa cargado, 40 corridas intercaladas por caso y modo.
- **Resultado:** precisión 79,2 % → 79,2 % (19/24), cobertura 100 % → 100 % (19/19), caracteres
  3 697 → 3 697. En este repositorio las palabras ya encuentran los dos archivos en los once casos:
  `relate` no agrega nada. Latencia p50 ≈ +40 µs (≈ +11 %), medida contra un control A/A que da ±4 µs.
- El beneficio de `relate` aparece solo cuando el umbral relativo deja fuera la definición:
  `python-two-files` (1/2 → 2/2) y `ts-namesake` B (1/2 → 2/2). Ningún caso empeora en precisión ni en
  cobertura, un resultado de las palabras nunca se desplaza y una búsqueda exacta queda idéntica.
- Prueba: `knowledge::tests::eval_bilingual_cases_before_and_after_the_code_map` (`--nocapture`
  imprime la tabla).

