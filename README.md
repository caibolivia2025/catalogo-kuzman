# Catálogo de audio · Sr. Kuzman

Portal web con dos catálogos que nunca se mezclan (Westinghouse y RCA), para los clientes del Caribe del Sr. Kuzman.
Sin precios: el cliente arma su pedido y lo manda por WhatsApp o correo.

## Qué hay aquí

| Carpeta / archivo | Qué es |
|---|---|
| `index.html` | El catálogo completo (una sola página) |
| `img/`, `c/`, `vid/` | Logos, fotos y reels |
| `thumbs/` | Miniaturas JPG para los correos de aviso |
| `api/notify.js` | Servidor de avisos: manda un correo al Sr. Kuzman |
| `api/_catalog.json` | Modelos para avisos y PDF (nombre, y cuando existan: código de barras `bc` y piezas por master carton `mc`) |
| `api/quote.js`, `api/_quote.js` | PDF imprimible de la cotización (`/quote.pdf?d=…`) |
| `api/_assets.js` | Logos y miniaturas para el PDF (lo genera el build) |

## Avisos al Sr. Kuzman

1. **Abrió el catálogo**: máximo uno cada 30 min por cliente.
2. **Resumen de la visita**: qué modelos vio y cuáles marcó como favoritos, al salir.
3. **Pedido de cotización**: modelos, cantidades y datos del cliente, con el **PDF adjunto** listo para imprimir.

El mensaje de WhatsApp del cliente también lleva el link al PDF (`/quote.pdf?d=…`): la cotización viaja dentro del link, no se guarda en ningún lado.

## Variables en Vercel (Settings → Environment Variables)

| Variable | Valor |
|---|---|
| `SMTP_USER` | Cuenta de Gmail/Workspace que manda los avisos (sin DNS) |
| `SMTP_PASS` | Contraseña de aplicación de esa cuenta |
| `RESEND_API_KEY` | Alternativa a Gmail: solo si algún día hay dominio verificado |
| `ALERT_TO` | `kuzman@hotpty.com` (por defecto) |
| `ALERT_CC` | Copia opcional |

Sin `SMTP_USER`/`SMTP_PASS` (ni Resend) el catálogo funciona igual; solo no salen los correos.
Los avisos por WhatsApp llegarán con JoeyBot (API oficial de WhatsApp) cuando su número esté activo; cada aviso ya trae su texto corto listo (`msg.wa`).

## Links personales

`https://<dirección-de-vercel>/?c=Nombre%20del%20Cliente` → el aviso dice quién abrió.
Con `&b=wh` o `&b=rca` el link abre directo en una marca.

## Para que no lleguen avisos de nuestros propios equipos

Abrir una vez en cada teléfono o computadora interna: `https://<dirección-de-vercel>/?yo`
(para volver a activarlos: `?yo=off`).
