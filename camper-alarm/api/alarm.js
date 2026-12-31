// Briefkasten zwischen Kurzbefehl und Camper-App.
// Befehl ablegen: /api/alarm?k=SCHLUESSEL&do=scharf|aus|wechseln     Abholen: /api/alarm?k=SCHLUESSEL
import { getStore } from '@netlify/blobs';

const TEXT = { scharf: 'Alarm wird scharf gestellt.', aus: 'Alarm wird ausgeschaltet.', wechseln: 'Alarm wird umgeschaltet.' };
const head = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' };

export default async req => {
  const q = new URL(req.url).searchParams, k = q.get('k') || '', cmd = q.get('do');
  if (!/^[a-f0-9]{32}$/.test(k)) return new Response('Schlüssel fehlt oder ist falsch.', { status: 403, headers: head });
  const store = getStore({ name: 'alarm', consistency: 'strong' });
  if (cmd) {
    if (!Object.hasOwn(TEXT, cmd)) return new Response('Unbekannter Befehl.', { status: 400, headers: head });
    await store.set(k, JSON.stringify({ id: Date.now(), cmd }));
    return new Response(TEXT[cmd], { headers: { ...head, 'content-type': 'text/plain; charset=utf-8' } });
  }
  const v = JSON.parse(await store.get(k) || 'null');
  return Response.json(v ? { ...v, age: Date.now() - v.id } : { id: 0 }, { headers: head });
};

export const config = { path: '/api/alarm' };
