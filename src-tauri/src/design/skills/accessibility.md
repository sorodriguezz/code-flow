# Accesibilidad (WCAG 2.1 AA)

- Contraste: texto normal 4.5:1, texto grande (24px, o 18.66px en negrita) 3:1, en modo claro y oscuro. Revisa los tokens de color en ambos modos.
- Cada imagen informativa lleva `alt`; las decorativas `alt: ""`.
- Cada campo lleva `label` visible; el placeholder no la reemplaza.
- Botones solo con ícono llevan `name` (se exporta como aria-label).
- Objetivos táctiles de al menos 44×44px.
- Texto de 12px o más; 16px para el cuerpo.
- Semántica: usa `as` (button, a, nav, header, main, h1–h3, ul/li, form, label) para que el código exportado sea accesible.
- No transmitas información solo con color: agrega ícono o texto (errores, estados).
- Orden de lectura = orden de los hijos en el árbol.
