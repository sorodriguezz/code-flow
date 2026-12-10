---
id: ssrf-outbound-fetch
title: SSRF - fetch saliente de URLs del usuario
description: Cómo descargar una URL elegida por el usuario sin que el servidor alcance loopback, redes privadas o metadatos de nube (DNS rebinding, IPv6, redirecciones, tamaño).
applies: [typescript, javascript]
files: ["*.ts", "*.js", "*.cjs", "*.mjs"]
origin: codeflow
unit:
  domain: security.ssrf
  version: "1.0.0"
  signals:
    - ["ssrf", "url del usuario", "user-supplied url", "user url", "fetch url", "descargar url", "download url", "link preview", "vista previa de enlace", "import from url", "importar desde url", "proxy de imagen", "image proxy", "avatar url", "callback url", "server fetches user-provided url", "oembed", "opengraph scrape", "cloud metadata endpoint", "import avatar from url", "fetch internal network", "el servidor descarga una imagen de una url", "acceso a la red interna desde la url", "webhook url configurada por el usuario", "downloads an image from a url"]
    - ["fetch", "http.get", "https.get", "axios", "request", "dns", "ip privada", "private ip", "localhost", "127.0.0.1", "169.254", "metadata", "metadatos", "redirect", "redirección", "rebinding", "blocklist", "allowlist"]
  invariant: La IP a la que se conecta es la misma que se validó (la validación vive en el lookup de la conexión, no en una resolución previa). Se rechaza si cualquier dirección resuelta cae en loopback, privada, link-local, ULA, multicast, NAT64 o 0.0.0.0/8, comparando tras normalizar IPv4 mapeada. IP literal se valida aparte. Cada redirección repite todo; hay tope de saltos, bytes y tiempo; agent propio sin keep-alive compartido.
  related: [security]
  verification: [ssrf-literal-forms-blocked, ssrf-rebinding-pinned, ssrf-redirect-revalidated, ssrf-size-timeout]
  sources: ["https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html", "https://nodejs.org/docs/latest/api/net.html", "https://nodejs.org/docs/latest/api/dns.html", "https://nodejs.org/docs/latest/api/http.html", "https://www.rfc-editor.org/rfc/rfc6890.html"]
  reviewed_at: "2026-12-08"
rules:
  - id: "HDP-SSRF-001"
    version: "1.0.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Valida la IP en el lookup de la propia conexión, de modo que la IP validada sea a la que se conecta; no resuelvas antes para comprobar y dejes que fetch resuelva otra vez."
    rationale: "Una segunda resolución entre la validación y la conexión permite DNS rebinding: la comprobación vio una IP pública y la conexión va a 127.0.0.1."
    applies: { any: ["operation:outbound-http"] }
    verification: { mode: "test", verifiers: ["check:unit","contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "OWASP SSRF Cheat Sheet leída: la lista de dominios sola no evita DNS rebinding, hay que validar las IP resueltas y conectar solo a direcciones validadas; una segunda resolución sin validar entre validación y conexión lo salta. Comprobado en Node 26.13: http.get con lookup propio lo usa; el fetch global ignora una opción lookup (0 llamadas, ENOTFOUND); con un Agent de undici (connect.lookup) sí funciona y debe atender all:true. Documenté fetch/undici en Versiones." }
    sources:
      - { url: "https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html", title: "Server-Side Request Forgery Prevention Cheat Sheet (OWASP)", kind: "official", claim: "Una lista de dominios por sí sola no evita el DNS rebinding: hay que validar las IP resueltas y conectar solo a direcciones validadas; se rechazan loopback, link-local, privadas, multicast y otras especiales, incluido IPv6.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-SSRF-002"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No conectes a destinos en loopback, privados, link-local (169.254.0.0/16, metadatos de nube), ULA, multicast, NAT64 o 0.0.0.0/8: rechaza si CUALQUIER dirección resuelta cae ahí, tras normalizar IPv4 mapeada."
    rationale: "Esas direcciones dan acceso a la red interna y a credenciales de metadatos; bloquear solo IPv4 o comparar el hostname como texto deja pasar [::1] o 0x7f.1."
    applies: { any: ["operation:outbound-http"] }
    verification: { mode: "test", verifiers: ["check:unit","contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "OWASP leída: rechazar loopback, link-local, privadas, multicast y especiales (IANA IPv4 e IPv6), incluida ULA fc00::/7, 0.0.0.0/8, NAT64 64:ff9b::/96 y 64:ff9b:1::/48, y normalizar IPv4 mapeada antes de comparar. Comprobado en Node 26.13: new URL normaliza 2130706433, 0x7f.1 y 127.1 a 127.0.0.1; BlockList.check('::ffff:127.0.0.1','ipv4') da false y con 'ipv6' da true, por eso el cuerpo pasa el tipo correcto." }
    sources:
      - { url: "https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html", title: "Server-Side Request Forgery Prevention Cheat Sheet (OWASP)", kind: "official", claim: "Una lista de dominios por sí sola no evita el DNS rebinding: hay que validar las IP resueltas y conectar solo a direcciones validadas; se rechazan loopback, link-local, privadas, multicast y otras especiales, incluido IPv6.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-SSRF-003"
    version: "1.0.0"
    severity: "MUST"
    authority: "convention"
    statement: "Parsea con new URL y usa u.hostname; exige http: o https:, sin usuario ni contraseña, y puerto permitido; valida aparte las IP literales (net.isIP), porque no pasan por lookup."
    rationale: "El texto crudo engaña (2130706433, 0x7f.1, a@127.0.0.1@evil.com); la URL normalizada y el esquema y puerto fijos acotan lo alcanzable."
    applies: { any: ["operation:outbound-http"] }
    verification: { mode: "test", verifiers: ["check:unit","contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "OWASP leída: esquema contra lista permitida (HTTP/HTTPS) y petición armada con esquema, puerto y ruta fijados por la aplicación. Comprobado en Node 26.13: new URL('http://a@127.0.0.1@evil.com/').hostname es evil.com y las IP literales no pasan por lookup (0 llamadas con undici), de ahí validarlas aparte. Convención razonable para un MUST." }
    sources:
      - { url: "https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html", title: "Server-Side Request Forgery Prevention Cheat Sheet (OWASP)", kind: "official", claim: "El esquema se comprueba contra una lista permitida (HTTP y HTTPS) y la petición se arma con esquema, puerto y ruta que la aplicación fija.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-SSRF-004"
    version: "1.0.0"
    severity: "MUST"
    authority: "invariant"
    statement: "No sigas redirecciones automáticamente: lee Location, resuélvela contra la URL actual y repite todas las validaciones en cada salto, con un tope (3)."
    rationale: "Un host público validado puede redirigir a http://127.0.0.1; el seguimiento automático salta el guardia."
    applies: { any: ["operation:outbound-http"] }
    verification: { mode: "test", verifiers: ["check:integration","check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "OWASP leída: deshabilitar el seguimiento de redirecciones del cliente para no saltar la validación. Revalidar cada salto es la extensión lógica del cuerpo. Comprobado en Node 26.13: fetch con redirect:'manual' devuelve la 302 real con Location (no opaca) y redirect:'error' rechaza; con undici igual. Con redirect:'follow' no se puede revalidar." }
    sources:
      - { url: "https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html", title: "Server-Side Request Forgery Prevention Cheat Sheet (OWASP)", kind: "official", claim: "Indica deshabilitar el soporte de redirecciones del cliente web; no trata la revalidación de cada salto.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-SSRF-005"
    version: "1.0.0"
    severity: "MUST"
    authority: "convention"
    statement: "Pon tope a los bytes de la respuesta (destruye la conexión al superarlo) y un único AbortSignal.timeout creado fuera y pasado a todos los saltos."
    rationale: "Una respuesta enorme o que no termina agota memoria o conexiones; la opción timeout de http.get solo emite un evento y no aborta."
    applies: { any: ["operation:outbound-http"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: tope de bytes, de tiempo y de saltos como defensa contra agotamiento. Doc de http leída: el evento 'timeout' solo notifica inactividad del socket y la petición debe destruirse a mano (por eso un único AbortSignal.timeout compartido). No es parte del contenido de OWASP." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "La descarga tiene tope de bytes, de tiempo total y de saltos.", status: "policy" }
  - id: "HDP-SSRF-006"
    version: "1.1.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Usa un agent propio (agent: false en http/https, o un Agent de undici dedicado) sin keep-alive compartido en la descarga de URLs del usuario."
    rationale: "La clave del pool de sockets no incluye la opción lookup: un agente keep-alive compartido reutiliza un socket creado sin validar y no llama a tu lookup (probado en Node 26.13)."
    applies: { any: ["operation:outbound-http"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "corrected", note: "Comprobado en Node 26.13: con un http.Agent keepAlive compartido, una segunda petición sin lookup al mismo host reutilizó el socket de la primera (el lookup no se volvió a llamar), mientras agent:false sin lookup sí resolvió. El rationale decía solo que se salta el lookup; precisé el mecanismo (la clave del pool no incluye lookup) y añadí el equivalente undici." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Sin sockets reutilizados que se salten el lookup validado.", status: "policy" }
  - id: "HDP-SSRF-007"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Si los destinos son hosts conocidos, prefiere una lista permitida a una de bloqueo, y añade egress por proxy o red aislada además del guardia."
    rationale: "Las listas de bloqueo son fáciles de eludir; el egress restringido es una defensa independiente del código."
    applies: { any: ["operation:outbound-http"] }
    verification: { mode: "manual", verifiers: [], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "OWASP leída: con destinos identificados se usa lista permitida; si no, la lista de bloqueo es la mejor opción disponible pero «no es un muro impenetrable» (sección Deny-list, Last Resort), y hay sección de capa de red. Ajusté la cita del source a lo que el texto dice (antes afirmaba «fáciles de eludir»)." }
    sources:
      - { url: "https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html", title: "Server-Side Request Forgery Prevention Cheat Sheet (OWASP)", kind: "official", claim: "Cuando los destinos están identificados la lista permitida es la opción; el bloqueo por IP «no es un muro impenetrable» y figura como último recurso (Deny-list, Last Resort), y hay una sección de protección en la capa de red.", status: "verified", reviewed_at: "2026-12-09" }
---
# SSRF - fetch saliente de URLs del usuario

## Problema
Si el servidor hace `fetch(url)` con una URL del usuario, el atacante pide `http://169.254.169.254/...`, `http://localhost:6379` o un nombre DNS suyo que resuelve a ellas. Validar el hostname como texto, o resolverlo y dejar que `fetch` resuelva otra vez, no basta: un segundo lookup permite DNS rebinding (OWASP).

## Aplica
Webhooks, vistas previas, importar desde URL, proxy de imágenes: destino controlado por un tercero.

## No aplica
Destinos fijos de configuración. Con hosts conocidos, la lista permitida es más fuerte (OWASP).

## Procedimiento
1. Parsea con `new URL(raw)` (WHATWG): normaliza `2130706433`, `0x7f.1`, `127.1` a `127.0.0.1` y `[::ffff:127.0.0.1]` a `[::ffff:7f00:1]`. Usa `u.hostname`, nunca el texto crudo.
2. Exige `http:`/`https:`, sin `u.username`/`u.password`, y puerto permitido (aquí 80/443).
3. IP literal (`net.isIP`, sin corchetes): valídala contra la lista; Node no llama a `lookup` para literales.
4. Construye `net.BlockList` con los rangos especiales (lista en el ejemplo; registros IANA). Pasa el tipo correcto a `check`: `check('::ffff:127.0.0.1','ipv4')` da false.
5. Pasa un `lookup` propio a `http(s).get`: resuelve con `dns.lookup(host, {all:true})`, rechaza si ALGUNA dirección está bloqueada y devuelve la lista (o la primera). Así la IP validada es la que conecta.
6. `agent: false`: un agente keep-alive reutiliza sockets por host y se salta el lookup.
7. Redirecciones: no las sigas solas; lee `Location`, resuélvela contra la URL actual y repite 1-7 (tope 3).
8. Tope de bytes (destruye la respuesta) y UN `AbortSignal.timeout` creado fuera de `safeGet` y pasado a todos los saltos. La opción `timeout` de `http.get` solo emite el evento `'timeout'`: haz `req.destroy()` en él.

## Invariantes
- Ninguna IP bloqueada es conectable, escrita como se escriba.
- Entre validar y conectar hay una sola resolución DNS.
- Cada redirección pasa por el guardia; hay tope de bytes y de tiempo.

## Errores frecuentes
- Comparar el hostname con `'localhost'` o con regex de IP: `127.0.0.1.nip.io` y `0x7f.1` pasan.
- Bloquear solo IPv4: `[::1]` y `::ffff:7f00:1` entran (OWASP).
- `redirect: 'follow'` (default de fetch): un salto validado redirige a `http://127.0.0.1`.

## Alternativas y compromisos
- Egress por proxy o red aislada: defensa real, cuesta infraestructura; además del guardia.
- Lista permitida: más segura, menos flexible. IMDSv2 reduce daño, no sustituye el guardia.

## Ejemplo correcto
```js
const dns = require('node:dns'), net = require('node:net'), http = require('node:http'), https = require('node:https');
const deny = new net.BlockList();
for (const c of '0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.0.0.0/24 192.168.0.0/16 192.0.2.0/24 192.88.99.0/24 198.18.0.0/15 198.51.100.0/24 203.0.113.0/24 224.0.0.0/4 240.0.0.0/4 ::/128 ::1/128 fc00::/7 fe80::/10 fec0::/10 ff00::/8 64:ff9b::/96 64:ff9b:1::/48 2001::/32 2001:db8::/32 2002::/16'.split(' ')) { const [a, p] = c.split('/'); deny.addSubnet(a, +p, net.isIP(a) === 6 ? 'ipv6' : 'ipv4'); }
const blocked = (ip) => deny.check(ip, net.isIP(ip) === 6 ? 'ipv6' : 'ipv4');
const lookup = (host, o, cb) => dns.lookup(host, { ...o, all: true }, (err, list) => {
  if (err) return cb(err);
  if (list.some((a) => blocked(a.address))) return cb(new Error('destino bloqueado'));
  o.all ? cb(null, list) : cb(null, list[0].address, list[0].family);
});
async function safeGet(raw, hops = 3, max = 1e6, signal = AbortSignal.timeout(10000)) {
  const u = new URL(raw), host = u.hostname.replace(/^\[|\]$/g, '');
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || !['', '80', '443'].includes(u.port)) throw new Error('url no permitida');
  if (net.isIP(host) && blocked(host)) throw new Error('destino bloqueado'); // literal: sin lookup
  const res = await new Promise((ok, ko) => (u.protocol === 'https:' ? https : http)
    .get(u, { lookup, agent: false, timeout: 5000, signal }, ok).on('error', ko).on('timeout', function () { this.destroy(new Error('timeout')); }));
  if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
    res.resume(); if (!hops) throw new Error('demasiadas redirecciones');
    return safeGet(new URL(res.headers.location, u).href, hops - 1, max, signal); // revalida todo
  }
  const parts = []; let n = 0;
  for await (const c of res) { if ((n += c.length) > max) { res.destroy(); throw new Error('demasiado grande'); } parts.push(c); }
  return Buffer.concat(parts);
}
```

## Contraejemplo
```js
async function badGet(raw) {
  const u = new URL(raw);
  const { address } = await dns.promises.lookup(u.hostname);   // valida
  if (blocked(address)) throw new Error('bloqueado');
  return fetch(raw);                                            // resuelve OTRA vez y sigue redirecciones
}
```
Rompe «una sola resolución» y «cada redirección se revalida».

## Casos límite
- `http://2130706433/`, `0x7f.1`, `[::ffff:127.0.0.1]`, `[::1]`, `localhost`: bloqueados (probado contra un servidor local).
- `http://a@127.0.0.1@evil.com/` tiene hostname `evil.com`: decide el resolvedor, no el texto.
- Rebinding (DNS pública y luego 127.0.0.1): el contraejemplo llega al servidor local; `safeGet` conecta a la 1.ª o aborta (probado con un stub de `dns.lookup`).
- `302 -> http://127.0.0.1/x` desde un host público: bloqueado en el 2.º salto.
- `64:ff9b::7f00:1` (NAT64): bloqueado; RFC 6890 lo marca global, pero alcanza IPv4 (OWASP).

## Verificación
- `ssrf-literal-forms-blocked`: las URL del caso límite no alcanzan un servidor en 127.0.0.1 (0 hits).
- `ssrf-rebinding-pinned`: stub de `dns.lookup` alterna pública/loopback; 0 hits.
- `ssrf-redirect-revalidated`: `302 -> loopback` falla; 4 saltos públicos fallan.
- `ssrf-size-timeout`: servidor que envía 2 MB o no responde; lanza.

## Versiones
Probado en Node 26.13: opción `lookup` en `http.request`; `net.BlockList` desde v15.0.0/v14.18.0; `autoSelectFamily` desde v20.0.0/v18.18.0, por eso el lookup recibe `all:true`. `fetch` global NO acepta `lookup` (se ignora: 0 llamadas, probado); su socket lo crea undici: usa un `Agent` de undici con `connect: { lookup }` (la misma función, atiende `all:true`) y `fetch(url, { dispatcher, redirect: 'manual' })`; la 302 llega con `Location`. Usa el `fetch` de la dependencia `undici` con su `Agent`: con el global falló por versiones distintas (undici 6.29). Undici incluido: Node 18 5.29, 20/22 6.x, 24 7.x, 26 8.x.
