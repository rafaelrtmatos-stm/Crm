// Service Worker do Rafa Arts CRM — cache do "app shell" (HTML/CSS/JS/imagens/fontes)
// para o sistema continuar abrindo mesmo sem internet.
// Isso NÃO sincroniza dados (vendas, clientes etc) — só garante que a interface carregue offline.

const CACHE_NAME = 'rafa-arts-shell-v11';
// Recado do toque na notificação para o app (ver App.tsx, lerRecadoNotificacao)
const CACHE_RECADO = 'crm-recado';
const URL_RECADO = '/__abrir-conversa';
const OFFLINE_URL = '/';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll([
      '/',
      '/manifest.json',
      '/icon-192.png',
      '/icon-512.png',
    ])).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME && k !== CACHE_RECADO).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Nunca intercepta nem cacheia módulos do Vite, desenvolvimento ou requisições internas de dev
  if (
    url.pathname.startsWith('/node_modules/') ||
    url.pathname.startsWith('/@') ||
    url.pathname.startsWith('/src/') ||
    url.pathname.endsWith('.tsx') ||
    url.pathname.endsWith('.ts') ||
    url.search.includes('import') ||
    url.search.includes('v=') ||
    url.search.includes('t=')
  ) {
    return;
  }

  // Nunca cacheia chamadas de API (Supabase/Firebase) — dados sempre precisam ser atuais/online.
  if (url.hostname.includes('supabase.co') || url.hostname.includes('firebaseio.com') || url.hostname.includes('googleapis.com')) {
    return;
  }

  // Navegação (abrir/recarregar a página): sempre busca fresco da rede (ignora cache HTTP
  // do proprio navegador, que senao pode servir um index.html antigo mesmo com F5).
  // Se conseguir buscar da rede, atualiza o cache do app shell com o HTML mais recente
  // (senao o "/" cacheado no install fica parado na versao antiga pra sempre e nunca
  // aponta pros arquivos JS/CSS certos quando ficar offline depois de um novo deploy).
  // Cai pro cache so se estiver realmente offline; se nem isso existir, devolve uma
  // resposta valida (nunca undefined) pra nao quebrar com "Failed to convert value to Response".
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request, { cache: 'no-store' }).then((networkResponse) => {
        if (networkResponse && networkResponse.status === 200) {
          const clone = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(OFFLINE_URL, clone));
        }
        return networkResponse;
      }).catch(() =>
        caches.match(OFFLINE_URL).then((cached) => cached || new Response(
          '<h1>Sem conexão</h1><p>Abra o app pelo menos uma vez online para habilitar o acesso offline.</p>',
          { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
        ))
      )
    );
    return;
  }

  // Assets estáticos same-origin (JS, CSS, imagens, fontes): cache-first, atualiza em segundo plano.
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(request).then((cached) => {
        const fetchPromise = fetch(request).then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const clone = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return networkResponse;
        }).catch((err) => {
          if (cached) return cached;
          throw err;
        });
        return cached || fetchPromise;
      })
    );
  }
});

// Clique numa notificacao de mensagem nova (mostrada via registration.showNotification pelo
// App.tsx): foca a aba do CRM que ja esta aberta e pede pra ela abrir a conversa; se nao houver
// nenhuma aba aberta, abre o CRM.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const phone = event.notification.data && event.notification.data.phone;
  const messageId = event.notification.data && event.notification.data.messageId;
  const agendamentoId = (event.notification.data && event.notification.data.agendamentoId) || null;
  // No iPhone, com o app em segundo plano, o postMessage às vezes chega antes de a página "acordar" e se
  // perde -- o app voltava na última conversa aberta. Por isso também deixa um recado guardado
  // (Cache Storage), que o app lê quando volta para a frente.
  const recado = caches.open(CACHE_RECADO).then((c) => c.put(URL_RECADO, new Response(JSON.stringify({ phone, messageId, agendamentoId, em: Date.now() }), { headers: { 'Content-Type': 'application/json' } }))).catch(() => {});
  event.waitUntil(
    recado.then(() => self.clients.matchAll({ type: 'window', includeUncontrolled: true })).then((clientList) => {
      const janelas = clientList.filter((c) => 'focus' in c);
      if (janelas.length) {
        // Avisa TODAS as janelas do CRM e traz para a frente a que o usuário está vendo. Antes só a PRIMEIRA da lista
        // recebia o aviso: com mais de uma aba/janela (ou uma sobra do navegador), ela podia ser uma escondida e o
        // clique se perdia -- só abria depois de atualizar a página.
        janelas.forEach((c) => { try { c.postMessage({ type: 'open-message-notification', phone, messageId, agendamentoId }); } catch (e) { /* janela fechando */ } });
        const melhor = janelas.find((c) => c.focused) || janelas.find((c) => c.visibilityState === 'visible') || janelas[0];
        return melhor.focus();
      }
      // CRM fechado (notificação push): abre já na conversa (App.tsx lê ?conversa=).
      if (self.clients.openWindow) return self.clients.openWindow(phone ? `/?conversa=${encodeURIComponent(phone)}${agendamentoId ? `&tarefa=${encodeURIComponent(agendamentoId)}` : ''}` : '/');
    })
  );
});

// Notificação PUSH (api/_lib/push.js): chega mesmo com o CRM fechado. Se o CRM estiver aberto e na
// frente (no computador/Android), ele mesmo já avisa com o cartão/aviso — não duplica. No iPhone sempre
// mostra (o iOS exige). A tag igual à do aviso do CRM faz uma substituir a outra.
self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch (e) { d = { titulo: 'Rafa Arts CRM', corpo: event.data ? event.data.text() : '' }; }
  event.waitUntil((async () => {
    const ios = /iPhone|iPad|iPod/i.test(self.navigator.userAgent || '');
    const janelas = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const crmNaFrente = janelas.some((c) => c.visibilityState === 'visible' && c.focused);
    if (crmNaFrente && !ios && d.tipo !== 'teste' && d.tipo !== 'tarefa') return;
    const ligacao = d.tipo === 'ligacao';
    await self.registration.showNotification(d.titulo || 'Rafa Arts CRM', {
      body: d.corpo || '',
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag: d.tag || undefined,
      renotify: !!d.tag,
      requireInteraction: ligacao || d.tipo === 'tarefa',
      vibrate: ligacao ? [500, 250, 500, 250, 500] : d.tipo === 'tarefa' ? [300, 150, 300, 150, 300] : [200, 100, 200],
      data: { phone: d.phone || null, agendamentoId: d.agendamentoId || null },
    });
  })());
});
