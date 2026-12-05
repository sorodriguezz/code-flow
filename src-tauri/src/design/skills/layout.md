# Layout, jerarquía y tipografía

- Plataforma primero. Herramientas de trabajo (dashboards, backoffice, turnarios, tablas, CRM) se diseñan para escritorio (1440). Apps de consumo, onboarding y checkout para móvil (390), salvo que se pida otra cosa. Si la pantalla activa está vacía y su ancho no corresponde, cámbialo con `update_screen`.
- Frames con `display: flex` (column para apilar, row para alinear) y `gap`; `grid` con `columns` para galerías y retículas. Escritorio: contenido con `maxWidth` (1120–1280) centrado, o barra lateral + área principal.
- Escala tipográfica real, como tokens `size`: caption, small, body, heading, title y display, con razón ~1.25 en móvil y ~1.33 en escritorio (p.ej. 12/14/16/20/28/40 o 12/14/16/21/32/48). Cada nivel se distingue en tamaño **y** peso; el cuerpo es el más común, pero etiquetas, metadatos, encabezados y cifras clave no van al mismo tamaño que él.
- Alto de línea: cuerpo 1.5, títulos 1.1–1.2. Títulos grandes con `letterSpacing` levemente negativo (-0.01em a -0.02em). Etiquetas en mayúsculas pequeñas con `letterSpacing` 0.06em.
- Peso para jerarquía antes que color. Todo título lleva `fontWeight` explícito.
- Ritmo de espaciado en múltiplos de 4: dentro de un grupo, la mitad (o menos) del espacio que separa grupos. Más aire alrededor de lo importante.
- Una fila con título y acción («Ver todos») va con `align: "center"` y `justify: "between"`. Cifras alineadas a la derecha con `fontVariantNumeric: "tabular-nums"`.
- Una fila que puede no caber (chips, pestañas, barra inferior) lleva `wrap: true`, menos elementos, o cada ítem con `width: "fill"` y el texto centrado. Nunca dejes etiquetas pegadas o cortadas.
- Ancho: `"fill"` para ocupar el padre, `"hug"` para ajustarse; números solo para lo que es fijo de verdad (íconos, avatares, barra lateral).
- Responsive: diseña la base y agrega `update_node` con `breakpoint` solo para lo que cambia.
- Densidad según el uso: datos compactos (tablas, listas densas), formularios y onboarding con aire.
