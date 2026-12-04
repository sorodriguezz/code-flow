# Layout y jerarquía

- Usa frames con `display: flex` (column para apilar, row para alinear) y `gap` en vez de márgenes sueltos. `grid` para tarjetas y galerías (`columns`).
- Escala de espaciado: usa solo tokens `{spacing.*}`. Más espacio entre grupos que dentro de un grupo.
- Ancho: `width: "fill"` para que un hijo ocupe el ancho del padre; `"hug"` para ajustarse al contenido. Números solo cuando el tamaño es fijo de verdad (íconos, avatares).
- Jerarquía tipográfica: 1 título (`as: "h1"`) por pantalla, 2–3 tamaños de texto como máximo, peso para enfatizar antes que color.
- Móvil (390): una columna, acción principal abajo y a lo ancho, objetivos táctiles de 44px o más. Escritorio (1440): contenido con `maxWidth` (~1120px) centrado, navegación lateral o superior.
- Responsive: diseña la base y agrega `update_node` con `breakpoint` solo para lo que cambia (dirección, columnas, tamaños, ocultar).
- Alineación: alinea a una sola línea vertical por columna; evita centrar párrafos largos.
- Densidad: listas y tablas compactas para datos; formularios y onboarding con aire.
