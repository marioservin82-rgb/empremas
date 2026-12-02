// Uso: node shots.mjs <TOKEN> <salida-dir> [nombre1,nombre2,...]
import { spawn } from 'child_process';
import fs from 'fs';

const [, , TOKEN, OUT, ONLY] = process.argv;
const BASE = 'http://localhost:3000';
const API = 'http://localhost:3001';
const hdr = { Authorization: 'Bearer ' + TOKEN };
const get = async (p) => (await fetch(API + p, { headers: hdr })).json();
import path from 'path'; const OUTABS = path.resolve(OUT); fs.mkdirSync(OUTABS, { recursive: true });

const clientes = await get('/api/clientes');
const carlos = clientes.find((c) => c.nombre === 'Carlos Ramírez');
const ventas = await get('/api/ventas');
const ventaId = ventas[0]?.id;

// [nombre, ruta, ancho, js previo (opcional, se ejecuta tras cargar), espera ms]
const SHOTS = JSON.parse(fs.readFileSync(new URL(process.env.SHOTS_FILE || './shots-final.json', import.meta.url), 'utf8'))
  .map((s) => ({ ...s, ruta: s.ruta.replace('{carlos}', carlos?.id).replace('{venta}', ventaId) }));

const chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', [
  '--headless=new', '--remote-debugging-port=9333', '--user-data-dir=' + OUTABS + '/_perfil', '--no-first-run',
  '--hide-scrollbars', '--window-size=600,900', 'about:blank',
], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 6000));
const targets = await (await fetch('http://localhost:9333/json')).json();
const page = targets.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

await send('Page.enable');
await send('Page.navigate', { url: BASE + '/registro' });
await esperar(1500);

let tokenActual = null;
for (const s of SHOTS) {
  if (ONLY && !ONLY.split(',').includes(s.nombre)) continue;
  const quiere = s.sinSesion ? null : (s.token === 'alt' ? process.env.ALT_TOKEN : TOKEN);
  if (quiere !== tokenActual) {
    await ev(quiere ? `localStorage.setItem('empremas_token', ${JSON.stringify(quiere)})` : `localStorage.removeItem('empremas_token')`);
    tokenActual = quiere;
  }
  const ancho = s.ancho || 520;
  await send('Emulation.setDeviceMetricsOverride', { width: ancho, height: 900, deviceScaleFactor: 2, mobile: false });
  await send('Page.navigate', { url: BASE + s.ruta });
  await esperar(s.espera || 2500);
  if (s.pre) { await ev(s.pre); await esperar(s.espera2 || 1200); }
  const alto = await ev(`(() => { const els=[...document.querySelectorAll('main *')]; const b=Math.max(...els.map(e=>e.getBoundingClientRect().bottom+window.scrollY)); return Math.min(${s.maxAlto || 2400}, Math.max(${s.minAlto || 380}, Math.ceil(b+56))); })()`);
  await send('Emulation.setDeviceMetricsOverride', { width: ancho, height: Math.ceil(alto), deviceScaleFactor: 2, mobile: false });
  await esperar(500);
  // ocultar botones flotantes (carrito / chat / indicador de Next) para que no tapen el contenido
  await ev(`(() => { const st = document.createElement('style'); st.textContent = 'nextjs-portal{display:none!important} .fixed{display:none!important}'; document.head.appendChild(st); })()`);
  await esperar(300);
  fs.writeFileSync(`${OUTABS}/${s.nombre}.txt`, String(await ev(`document.querySelector('main')?.innerText || document.body.innerText`)));
  const params = { format: 'png' }; if (s.clip) { const y1 = s.clip[1] === 'fin' ? alto : s.clip[1]; params.clip = { x: 0, y: s.clip[0], width: ancho, height: Math.min(alto, y1) - s.clip[0], scale: 1 }; }
  const r = await send('Page.captureScreenshot', params);
  fs.writeFileSync(`${OUTABS}/${s.nombre}.png`, Buffer.from(r.result.data, 'base64'));
  console.log('ok', s.nombre, ancho + 'x' + alto);
}
ws.close();
chrome.kill();
process.exit(0);
