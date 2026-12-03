import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';

const CHECK_INTERVAL_MS = 15 * 60 * 1000;
const ENTRY_PATTERN = /\/assets\/index-[\w-]+\.js/;

/** O service worker abre a cópia salva do app; aqui comparamos o script em uso com o publicado. */
async function hasNewVersion() {
  const running = document.querySelector('script[type="module"][src]')?.getAttribute('src')?.match(ENTRY_PATTERN)?.[0];
  if (!running) return false; // desenvolvimento: não há bundle versionado
  const response = await fetch('/', { cache: 'no-store' });
  if (!response.ok) return false;
  const published = (await response.text()).match(ENTRY_PATTERN)?.[0];
  return Boolean(published && published !== running);
}

async function reloadWithNewVersion() {
  try {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith('tem-o-que-shell-')).map((key) => caches.delete(key)));
  } finally {
    window.location.reload();
  }
}

export function UpdateNotice() {
  const [available, setAvailable] = useState(false);
  const [updating, setUpdating] = useState(false);

  useEffect(() => {
    const check = () => {
      if (document.visibilityState !== 'visible' || !navigator.onLine) return;
      hasNewVersion().then((found) => { if (found) setAvailable(true); }).catch(() => undefined); // sem rede: tenta na próxima
    };
    check();
    const timer = window.setInterval(check, CHECK_INTERVAL_MS);
    document.addEventListener('visibilitychange', check);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', check); };
  }, []);

  if (!available) return null;
  return (
    <div role="status" className="fixed inset-x-3 top-[calc(0.75rem+env(safe-area-inset-top))] z-[80] mx-auto flex max-w-md items-center justify-between gap-3 rounded-2xl bg-slate-900 py-2 pl-4 pr-2 text-sm text-white shadow-2xl">
      <span>Nova versão disponível.</span>
      <button onClick={() => { setUpdating(true); void reloadWithNewVersion(); }} disabled={updating} className="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-xl bg-white px-4 font-semibold text-slate-900 disabled:opacity-60">
        <RefreshCw className="h-4 w-4" />{updating ? 'Atualizando…' : 'Atualizar'}
      </button>
    </div>
  );
}
