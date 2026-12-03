// Purge any legacy shared API cache on service worker activation so private
// authenticated Supabase responses are never served across account switches.
self.addEventListener('activate', (event) => {
  event.waitUntil(caches.delete('supabase-api'));
});
