/**
 * Service worker de la app del pasajero.
 *
 * ⚠️ SCOPE `/app/` Y NADA MÁS. El sitio de la campaña no tiene service worker y
 * no debe tenerlo: se sirve por GitHub Pages con su propia caché y agregarle
 * uno sólo traería una capa más donde quedarse pegado. Por eso este archivo
 * vive en `/app/` y no en la raíz — la ubicación es la que fija el alcance.
 *
 * Aunque el alcance sea `/app/`, sí intercepta lo que esta página pide de
 * afuera (las fuentes, `datos.js`), porque el alcance dice qué páginas controla,
 * no a qué servidores pueden hablarle.
 *
 * Patrón tomado de `silva-salud-fatiga`, que corre esto mismo en producción
 * para el mismo cliente.
 *
 * ⚠️ AL CAMBIAR CUALQUIER ARCHIVO DE LA APP, SUBIR VERSION. Un service worker
 * viejo sirviendo archivos viejos es el error más caro de este tipo de app
 * porque no parece un problema de caché: parece que el cambio nunca se hizo.
 */
'use strict';

const VERSION = 'v81';
const CACHE   = 'checkin-app-' + VERSION;

/* Lo que hace falta para que la pantalla se dibuje entera sin red. Las cifras
   y la dirección del servidor entran acá a propósito: sin `datos.js` la app
   muestra los números de respaldo del HTML, que envejecen. */
const PRECARGA = [
  './',
  './index.html',
  './app.js',
  '../config.js',
  '../cola.js',
  '../datos.js',
  '../fonts/BigShoulders-700-latin.woff2',
  '../fonts/MartianMono-700-cifras.woff2',
  '../fonts/SourceSans3-400-latin.woff2',
  '../fonts/SourceSans3-600-latin.woff2',
  /* ⚠️ LOS QUE LA APP PIDE DE VERDAD. Acá estaba el `.png` del logo, que la app
     NO usa: el `<img>` apunta al `.webp` desde hace versiones, así que sin
     conexión se bajaba un archivo que nadie iba a mostrar y el que sí hacía
     falta no estaba. Van los dos formatos del isotipo porque el navegador elige
     uno u otro según lo que soporte, y los dos juntos pesan 5 KB. */
  '../img/iso-silva-blanco-96.avif',
  '../img/iso-silva-blanco-96.webp',
  '../img/logo-silva-blanco-400.webp',
  '../img/icon-192.png'
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    /* Uno por uno y sin cortar ante un fallo: con `addAll`, un solo archivo que
       falte tumba la instalación entera y la app se queda sin service worker
       para siempre, sin decir por qué. */
    await Promise.all(PRECARGA.map(async url => {
      try { await cache.add(new Request(url, { cache: 'reload' })); }
      catch (e) { /* ese archivo se buscará en la red cuando haga falta */ }
    }));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const viejas = (await caches.keys()).filter(k => k.startsWith('checkin-app-') && k !== CACHE);
    await Promise.all(viejas.map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const req = event.request;

  /* Sólo GET. Los registros van por POST al servidor y no se cachean nunca:
     una respuesta guardada de un alta sería una mentira la próxima vez. */
  if (req.method !== 'GET') return;

  /* Al servidor se va siempre por la red. Es el estado del vuelo: servirlo de
     una caché es mostrar un vuelo que ya despegó como si estuviera esperando. */
  if (req.url.indexOf('script.google.com') > -1 ||
      req.url.indexOf('script.googleusercontent.com') > -1) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const guardado = await cache.match(req, { ignoreSearch: true });

    /* La red corre siempre por detrás, haya o no algo guardado: es lo que
       impide que una versión vieja se quede pegada. */
    const enLaRed = fetch(req).then(resp => {
      if (resp && resp.ok && resp.type === 'basic') cache.put(req, resp.clone());
      return resp;
    }).catch(() => null);

    /* ⚠️ EL DOCUMENTO VA A LA RED PRIMERO, CON UN TOPE CORTO. El resto sigue
       siendo caché primero.

       Con caché primero para todo, al publicar una versión nueva la primera
       visita de cada persona recibía el `index.html` VIEJO junto con el
       `app.js` NUEVO —porque el JS entra por otra petición y a veces llega
       fresco—. El JS buscaba elementos que ese HTML todavía no tenía, y la app
       quedaba en blanco hasta recargar. Pasó de verdad, con el bloque del
       ranking recién publicado.

       El HTML es lo que define qué elementos existen, así que es lo único que
       no puede ir atrasado respecto del código. Pesa unos 60 kB y va solo: mil
       quinientos milisegundos es lo que se le da para llegar. Si no llega
       —que en la red de esta campaña pasa— se sirve el guardado, igual que
       antes, y no se pierde nada. */
    if (guardado && req.mode === 'navigate') {
      const carrera = await Promise.race([
        enLaRed,
        new Promise(r => setTimeout(() => r(null), 1500))
      ]);
      if (carrera) return carrera;
      event.waitUntil(enLaRed);
      return guardado;
    }

    /* Caché primero: la pantalla se dibuja en milisegundos en vez de esperar a
       la red. En una red lenta —la de esta campaña— la diferencia es entre ver
       el pase al instante o mirar una pantalla vacía. */
    if (guardado) { event.waitUntil(enLaRed); return guardado; }

    const respuesta = await enLaRed;
    if (respuesta) return respuesta;

    /* Sin red y sin nada guardado: si pedían una página, se les da la app. */
    if (req.mode === 'navigate') {
      const app = await cache.match('./index.html');
      if (app) return app;
    }
    return new Response('Sin conexión', { status: 503, statusText: 'Sin conexión' });
  })());
});

/* La app pide saltar la espera cuando el usuario acepta actualizar. */
self.addEventListener('message', event => {
  if (event.data === 'actualizar') self.skipWaiting();
});

/* ═══════════════════════════════════════════════════════════════════════════
   NOTIFICACIONES

   ⚠️ EL PUSH LLEGA VACÍO. Cifrar la carga de un push exige AES-GCM y Apps
   Script no lo tiene, así que el servidor manda un push SIN CUERPO: sólo sirve
   para despertar a este worker. El texto lo pide acá, por el mismo camino de
   siempre, y nunca pasa por el servicio de push de Google o Apple.

   ⚠️ UN SERVICE WORKER NO TIENE `localStorage`. Lo que necesita para preguntar
   —a dónde, y con qué token— lo deja la app en IndexedDB `cxv-push`. Si eso
   no está, igual hay que mostrar ALGO: un push que despierta y no muestra nada
   hace que el navegador muestre su propio aviso genérico («Esta página se
   actualizó en segundo plano»), que es peor que cualquier texto propio.
   ═══════════════════════════════════════════════════════════════════════════ */

const PUSH_BD = 'cxv-push';
const PUSH_ALMACEN = 'datos';

function abrirBD() {
  return new Promise((ok, mal) => {
    const p = indexedDB.open(PUSH_BD, 1);
    p.onupgradeneeded = () => {
      if (!p.result.objectStoreNames.contains(PUSH_ALMACEN)) {
        p.result.createObjectStore(PUSH_ALMACEN, { keyPath: 'id' });
      }
    };
    p.onsuccess = () => ok(p.result);
    p.onerror = () => mal(p.error);
  });
}

function leerBD(id) {
  return abrirBD().then(bd => new Promise(ok => {
    const p = bd.transaction(PUSH_ALMACEN, 'readonly').objectStore(PUSH_ALMACEN).get(id);
    p.onsuccess = () => ok(p.result || null);
    p.onerror = () => ok(null);
  })).catch(() => null);
}

function guardarBD(valor) {
  return abrirBD().then(bd => new Promise(ok => {
    const p = bd.transaction(PUSH_ALMACEN, 'readwrite').objectStore(PUSH_ALMACEN).put(valor);
    p.onsuccess = () => ok(true);
    p.onerror = () => ok(false);
  })).catch(() => false);
}

/* La app deja acá lo que el worker va a necesitar cuando lo despierten. */
self.addEventListener('message', event => {
  if (event.data && event.data.tipo === 'push-datos') {
    event.waitUntil(guardarBD({ id: 'yo', api: event.data.api, token: event.data.token }));
  }
});

self.addEventListener('push', event => {
  event.waitUntil((async () => {
    const POR_DEFECTO = {
      titulo: 'Un Check-in por la Vida',
      texto: 'Hay novedades de la ruta que ayudaste a financiar.'
    };
    let aviso = POR_DEFECTO, estado = '', vuelo = '', personal = '', etapa = null;
    let respondio = false, personales = [];
    try {
      const yo = await leerBD('yo');
      if (yo && yo.api) {
        /* El `endpoint` de este teléfono (2026-11-28): el servidor marca por
           teléfono qué aviso personal ya mostró. Sin él, con dos teléfonos de
           la misma persona, el primero se lo llevaba y el segundo mostraba el
           de la ruta. */
        let endpoint = '';
        try { const sub = await self.registration.pushManager.getSubscription(); endpoint = sub ? sub.endpoint : ''; }
        catch (e) { /* sin suscripción a mano: el servidor usa el token */ }
        /* ⚠️ CON TOPE DE TIEMPO. El navegador le da a un worker despertado unos
           pocos segundos; si el `fetch` no vuelve, la promesa queda colgada y
           el aviso no se muestra nunca. Apps Script en frío tarda más que eso,
           así que el respaldo genérico no es un caso raro: es lo que se ve la
           primera vez del día. */
        const corte = new Promise(r => setTimeout(() => r(null), 8000));
        const pedido = fetch(yo.api, {
          method: 'POST',
          body: JSON.stringify({ action: 'avisos', token: yo.token || '', endpoint })
        }).then(r => r.text()).then(t => { try { return JSON.parse(t); } catch (e) { return null; } })
          .catch(() => null);
        const r = await Promise.race([pedido, corte]);
        if (r && r.ok) {
          respondio = true;
          /* Todos los personales pendientes de este teléfono (5c). Un servidor
             de antes manda uno solo, en `aviso`. */
          personales = Array.isArray(r.personales) ? r.personales.filter(p => p && p.titulo && p.tipo) : [];
          if (!personales.length && r.personal && r.aviso && r.aviso.titulo) {
            personales = [{ tipo: r.personal, titulo: r.aviso.titulo, texto: r.aviso.texto }];
          }
        }
        if (r && r.ok && r.aviso && r.aviso.titulo) {
          aviso = r.aviso; estado = r.estado || '';
          /* De qué ruta habla este aviso. Desde que una empresa puede financiar
             su propio vuelo, el servidor lo dice y acá hace falta para dos
             cosas: no pisar el aviso de otra ruta y no callar el de la segunda
             por haber visto la primera. */
          vuelo = r.vuelo || '';
          personal = r.personal || '';
          etapa = r.etapa || null;
        }
      }
    } catch (e) {}

    /* ⚠️ NO SE REPITE EL MISMO AVISO. El servicio de push puede entregar el
       mismo mensaje más de una vez, y `avisarDelVuelo` se puede tocar dos
       veces sin querer. Con `tag` el navegador reemplaza el anterior en vez de
       apilar dos iguales, y la marca en IndexedDB evita volver a sonar por una
       etapa que esta persona ya vio. */
    /* ⚠️ LA MARCA DE «ya lo vi» ES POR RUTA. Guardando sólo la etapa, el
       teléfono de alguien que está en dos rutas —la campaña y la de su
       empresa— se callaba el segundo «tu ruta está en el aire» porque ya había
       visto el de la otra. */
    /* ⚠️ Y AHORA HACE ALGO (pendiente 14 de la auditoría del push). Este `if`
       tenía el cuerpo vacío y guardaba UNA sola etapa, no una por ruta como
       dice el comentario de arriba: la casilla del plan afirmaba un arreglo que
       no existía. Igual HAY QUE MOSTRAR ALGO —un `push` atendido sin
       notificación hace que el navegador muestre la suya—, así que lo que se
       puede hacer es que la etapa ya vista de ESA ruta llegue EN SILENCIO: con
       el mismo `tag` reemplaza a la anterior, y si la persona ya la había
       cerrado, aparece sin volver a sonar ni vibrar. La marca vieja —una sola
       clave— se ignora: a lo sumo suena una vez más. */
    /* ⚠️ EL AVISO PERSONAL TIENE SU PROPIO `tag` (2026-11-28): con el de la
       ruta, «¡Ya apareces en nuestra web!» reemplazaba en el teléfono al
       «tu ruta está en el aire», o al revés. Y no pasa por la marca de «ya lo
       vi» de la ruta: el servidor ya lo da una sola vez por teléfono. El de la
       web abre la portada, donde está su nombre; el del ranking, la app. */
    if (personal && personales.length) {
      await guardarBD({ id: 'ultimoPersonal', lista: personales, t: Date.now() });
      for (const p of personales) {
        await self.registration.showNotification(p.titulo, {
          body: p.texto,
          icon: '../img/icon-192.png',
          badge: '../img/icon-192.png',
          tag: 'cxv-personal-' + p.tipo,
          data: { url: p.tipo === 'web' ? '../' : './' }
        });
      }
      /* ⚠️ Y LA ETAPA, SI ES NUEVA PARA ESTE TELÉFONO (5b, 2026-11-28). El push
         que despertó al worker pudo ser el de la etapa: si el personal se lo
         ganaba, esa etapa no se volvía a mandar nunca y este teléfono la
         perdía. Con la marca de siempre, una etapa ya vista no se repite. */
      if (etapa && etapa.estado && etapa.aviso && etapa.aviso.titulo) {
        const v0 = await leerBD('visto');
        const vs = (v0 && v0.porRuta && typeof v0.porRuta === 'object') ? v0.porRuta : {};
        const rt = etapa.vuelo || '-';
        if (vs[rt] !== etapa.estado) {
          vs[rt] = etapa.estado;
          await guardarBD({ id: 'visto', porRuta: vs });
          await self.registration.showNotification(etapa.aviso.titulo, {
            body: etapa.aviso.texto,
            icon: '../img/icon-192.png',
            badge: '../img/icon-192.png',
            tag: 'cxv-vuelo' + (etapa.vuelo ? '-' + etapa.vuelo : '') + '-' + etapa.estado,
            renotify: false,
            data: { url: './' }
          });
        }
      }
      return;
    }
    /* ⚠️ EL SERVIDOR CONTESTÓ QUE NO HAY NADA NUEVO —ni personal ni una etapa
       con aviso— Y HUBO PERSONALES EN LAS ÚLTIMAS 24 H: se repiten ésos, EN
       SILENCIO y con su etiqueta (5b). Casi siempre es el mismo push entregado
       dos veces, y el genérico «Hay novedades de la ruta» anunciaba una
       novedad que no había. Algo hay que mostrar: un push sin notificación hace
       que el navegador muestre la suya.
       ⚠️ SÓLO SI CONTESTÓ (5c). Sin respuesta no se sabe qué push era: si era
       el de una etapa nueva, repetir el personal viejo en silencio la tapaba
       para siempre. Sin respuesta, el genérico, como siempre. */
    if (!estado && respondio) {
      const ult = await leerBD('ultimoPersonal');
      const lista = ult && Array.isArray(ult.lista) ? ult.lista
                  : (ult && ult.titulo ? [{ tipo: ult.tipo, titulo: ult.titulo, texto: ult.texto }] : []);
      if (lista.length && Date.now() - (ult.t || 0) < 86400000) {
        for (const p of lista) {
          await self.registration.showNotification(p.titulo, {
            body: p.texto,
            icon: '../img/icon-192.png',
            badge: '../img/icon-192.png',
            tag: 'cxv-personal-' + p.tipo,
            silent: true,
            data: { url: p.tipo === 'web' ? '../' : './' }
          });
        }
        return;
      }
    }
    const visto = await leerBD('visto');
    const vistas = (visto && visto.porRuta && typeof visto.porRuta === 'object') ? visto.porRuta : {};
    const ruta = vuelo || '-';
    const yaVisto = !!estado && vistas[ruta] === estado;
    if (estado && !yaVisto) {
      vistas[ruta] = estado;
      await guardarBD({ id: 'visto', porRuta: vistas });
    }

    return self.registration.showNotification(aviso.titulo, {
      body: aviso.texto,
      icon: '../img/icon-192.png',
      badge: '../img/icon-192.png',
      /* ⚠️ EL `tag` LLEVA LA RUTA. Con `cxv-vuelo-en_curso` a secas, el aviso
         de la ruta de una empresa REEMPLAZABA en el teléfono al de la campaña
         —el navegador trata el mismo `tag` como el mismo aviso— y la persona
         veía uno solo donde había dos noticias distintas. */
      /* ⚠️ SIN RESPUESTA DEL SERVIDOR —el `fetch` cortado a los 8 s— el `tag`
         queda en `cxv-vuelo` para todas las rutas, y es a propósito: sin
         respuesta no se sabe de qué ruta es el push (llega vacío), el texto es
         el genérico e idéntico para todas, así que juntarlos no esconde nada,
         y evita apilar el mismo push entregado dos veces. */
      tag: 'cxv-vuelo' + (vuelo ? '-' + vuelo : '') + (estado ? '-' + estado : ''),
      renotify: false,
      silent: yaVisto,
      data: { url: './' }
    });
  })());
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const destino = (event.notification.data && event.notification.data.url) || './';
  event.waitUntil((async () => {
    /* El aviso «apareces en la web» lleva a la portada, que es donde está el
       nombre (2026-11-28). */
    if (destino === '../') {
      if (self.clients.openWindow) return self.clients.openWindow(new URL('../', self.registration.scope).href);
      return;
    }
    const abiertas = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    /* Si la app ya está abierta se la trae al frente en vez de abrir otra: dos
       pestañas de la misma app es lo que pasa si no se mira. */
    for (const c of abiertas) {
      if (c.url.indexOf('/app/') > -1 && 'focus' in c) return c.focus();
    }
    if (self.clients.openWindow) return self.clients.openWindow('./');
  })());
});
