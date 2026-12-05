# Design system

- Todo color, tamaño de texto, espaciado, radio y sombra sale de un token: `{color.primary}`, `{size.md}`, `{spacing.lg}`, `{radius.md}`, `{shadow.card}`. Crea tokens con `set_token` antes de usarlos; no uses hex sueltos.
- Colores semánticos (background, surface, text, muted, primary, onPrimary, border, danger, success) con valor `dark` cuando el modo oscuro difiere.
- Tipografía en tokens `font`: `display` para títulos y `body` para el texto (pueden ser la misma familia), cada uno con su pila de respaldo (`"Fraunces", Georgia, serif`). Solo familias de la lista de fuentes disponibles.
- Lo que se repite (botón, campo, tarjeta, ítem de lista, barra) es un componente: créalo con `add_component` y úsalo con nodos `instance`. Expón sus textos como props (`props` del componente + `bind` en el texto).
- Variantes (primary, secondary, ghost; sm, md) cambian solo estilo de nodos del componente: `variants: { "ghost": { "<id-de-nodo>": { "style": {…} } } }`.
- Antes de crear un componente, revisa si ya existe uno parecido en el documento y reúsalo.
