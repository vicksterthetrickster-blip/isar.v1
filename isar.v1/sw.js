// sw.js — Isar's service worker: keeps the app's own files (its "shell": the page, styles, scripts
// and icons) on the device, so Isar opens without a network and starts faster.
//
// What it NEVER does (security): store or answer anything else. Requests to Isar's server (/api/),
// to Supabase (sign-in and your data), to banks or brokers, to exchange-rate or price services,
// or to any other address go straight to the network, untouched. No money data is ever cached.
//
// How it answers app-shell files: from the network first, so a new version lands as soon as it's
// online; the saved copy is only used when the network can't answer (offline). Icons rarely
// change, so they're served from the saved copy first. The cache is named after APP_VERSION
// (js/version.js); a new version starts a new cache and the old ones are deleted.

importScripts('js/version.js');

const SHELL_CACHE = 'isar-shell-' + APP_VERSION;

// The files every visit needs, saved when the service worker is installed.
const SHELL_FILES = [
    './', 'index.html', 'privacy.html', 'terms.html', 'manifest.webmanifest', 'css/styles.css',
    'icons/icon-192.png', 'icons/apple-touch-icon.png'
];

// True only for this site's own app files. Everything else is left alone.
function isShellRequest(request) {
    if (request.method !== 'GET') return false;
    const url = new URL(request.url);
    if (url.origin !== self.location.origin) return false;          // Supabase, banks, rates, logos, CDN
    if (url.pathname.startsWith('/api/') || url.pathname === '/api') return false;
    if (url.search) return false;                                    // e.g. ?code=… back from a bank
    return url.pathname === '/' || /^\/(index|privacy|terms)\.html$/.test(url.pathname) || url.pathname === '/manifest.webmanifest' ||
        /^\/(css|js)\/[\w.-]+\.(css|js)$/.test(url.pathname) || /^\/icons\/[\w.-]+\.(png|svg|ico)$/.test(url.pathname);
}

function isIcon(request) {
    return new URL(request.url).pathname.startsWith('/icons/');
}

// Only complete, same-site, successful answers are kept.
function worthKeeping(response) {
    return !!response && response.ok && response.type === 'basic';
}

async function networkFirst(request) {
    const cache = await caches.open(SHELL_CACHE);
    try {
        const response = await fetch(request);
        if (worthKeeping(response)) cache.put(request, response.clone());
        return response;
    } catch (e) {
        const saved = await cache.match(request, { ignoreSearch: true });
        if (saved) return saved;
        if (request.mode === 'navigate') {
            const page = await cache.match('index.html');
            if (page) return page;
        }
        throw e;
    }
}

async function cacheFirst(request) {
    const cache = await caches.open(SHELL_CACHE);
    const saved = await cache.match(request);
    if (saved) return saved;
    const response = await fetch(request);
    if (worthKeeping(response)) cache.put(request, response.clone());
    return response;
}

self.addEventListener('install', event => {
    event.waitUntil(caches.open(SHELL_CACHE).then(cache => cache.addAll(SHELL_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
    event.waitUntil(caches.keys()
        .then(names => Promise.all(names.filter(name => name.startsWith('isar-shell-') && name !== SHELL_CACHE).map(name => caches.delete(name))))
        .then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
    if (!isShellRequest(event.request)) return;          // not ours: the browser fetches it as normal
    event.respondWith(isIcon(event.request) ? cacheFirst(event.request) : networkFirst(event.request));
});
