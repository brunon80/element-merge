// 🧠 Sonda do OOM do celular (22/nov/2026): prova VIVA que o pipeline novo
// aguenta o pior cenário do usuário — o exército completo de Nv.7 em campo.
//  1) os GLBs Basis parseiam sem erro (KTX2 + transcoder de public/basis);
//  2) o bestiário abre, rola e carrega cards sem derrubar nada;
//  3) o heap JS com TODAS as 32 malhas em cache fica MUITO abaixo dos ~1,5 GB
//     que matavam a aba (antes: só as texturas decodificadas passavam de 1 GB);
//  4) `cacheStats` conta as malhas e o peso estimado bate o teto da casa.
// Uso: npm run dev + node qa/probe-memory-oom.mjs [saidaDir]
import { chromium } from 'playwright';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// antes de abrir o browser: cada GLB da linha TEM de declarar KHR_texture_-
// basisu (a varredura byte-a-byte que o teste unitário não pode fazer — o
// tsconfig do jogo é DOM puro). Se alguém commitar PNG cru de volta, a sonda
// para aqui com o dedo em riste.
{
  const files = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.glb')) files.push(p);
    }
  };
  walk('src/models');
  const cru = files.filter((f) => {
    const buf = readFileSync(f);
    const jsonLen = buf.readUInt32LE(12);
    return !buf.toString('utf8', 20, 20 + jsonLen).includes('KHR_texture_basisu');
  });
  if (files.length < 30 || cru.length) {
    console.error(`GLBs sem KTX2: ${cru.length}/${files.length}`, cru.slice(0, 5));
    process.exit(1);
  }
  console.log(`GLBs: ${files.length} com KHR_texture_basisu ✓`);
}

const OUT = process.argv[2] ?? '/tmp/opencode/shots-memory';
mkdirSync(OUT, { recursive: true });
const URL_APP = process.env.QA_URL ?? 'http://localhost:5173/element-merge/';

// espécies Nv.7 compostas (as 3×1024² de cada) + as Nv.8/9/10 que existem na
// enciclopédia; o spawn é by-id e o debug libera o card selado
const SQUAD = ['cristal', 'nevoa', 'obsidiana', 'pantano', 'plasma', 'tempestade'];

const msgs = [];
const browser = await chromium.launch({
  args: ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
page.setDefaultTimeout(120_000); // SwiftShader + transcode de 16 GLBs na CPU: tudo aqui é lesma
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning')
    msgs.push(`[${m.type()}] ${m.text().slice(0, 220)}`);
});
page.on('pageerror', (e) => msgs.push(`[pageerror] ${String(e).slice(0, 220)}`));

await page.goto(URL_APP, { waitUntil: 'load' });
await page.waitForTimeout(2200);
// 📈 monitor vivo: pica o campo/cache/heap a cada 2s e anota o PIPOCO de
// unidades em campo (a batalha pode ter começado sozinha e encerrado a
// partida — o estado final não conta a história do pico de memória)
await page.evaluate(() => {
  window.__peak = { units: 0 };
  window.__samples = [];
  setInterval(() => {
    const st = window.__qa?.store.getState();
    if (!st) return;
    const n = st.units.length;
    if (n > window.__peak.units) window.__peak.units = n;
    const c = window.__qa.cacheStats();
    window.__samples.push({
      units: n,
      phase: st.phase,
      cache: c.count,
      costMB: Math.round(c.costBytes / 1048576),
      heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null,
    });
  }, 2000);
});

// transcoder: a página DEV tem de conseguir buscar o WASM do transcode (o
// KTX2Loader só chama quando o primeiro GLB Basis chega — busca ativa aqui)
const transcoderOk = await page.evaluate(async () => {
  const base = new URL('.', document.baseURI).pathname;
  const r = await fetch(`${base}basis/basis_transcoder.wasm`);
  return { ok: r.ok, bytes: (await r.arrayBuffer()).byteLength };
}).catch((e) => ({ ok: false, err: String(e) }));

// debug ON → exército Nv.7 direto do bestiário
await page.click('[data-testid="open-settings"]');
await page.click('[data-testid="settings-tab-debug"]');
await page.click('[data-testid="debug-toggle"]');
await page.click('[data-testid="close-settings"]');
await page.click('[data-testid="play"]');
await page.waitForSelector('[data-testid="shop"]');
// 🎓 o tutorial da luvinha BARRA spawn debug (`gateTutorial('debug')` é non
// grata em qualquer passo) — pular antes de montar o exército
if (await page.locator('[data-testid="tutorial-skip"]').isVisible().catch(() => false)) {
  await page.click('[data-testid="tutorial-skip"]');
  await page.waitForTimeout(400);
}

let spawned = 0;
let spawnFails = 0;
for (let round = 0; round < 2 && spawned < 12; round++) {
  await page.click('[data-testid="open-bestiary"]');
  await page.waitForSelector('[data-testid="bestiary"]');
  for (const id of SQUAD) {
    const btn = page.locator(`[data-testid="debug-spawn-${id}"]`);
    if (!(await btn.isVisible().catch(() => false))) continue;
    await btn.click();
    await page.waitForTimeout(350);
    const state = await page.evaluate(() => ({
      phase: window.__qa.store.getState().phase,
      units: window.__qa.store.getState().units.length,
    }));
    if (state.phase !== 'preparation') {
      // A BATALHA COMEÇOU SOZINHA (timer da preparação ou derrota que encerrou
      // a partida): spawnDebugUnit recusaria tudo daqui para frente — é a
      // armadilha que fazia a sonda contar 12 cliques e 0 unidades no campo.
      console.log(`(batalha em curso: fase=${state.phase} unidades=${state.units} — encerrando spawns)`);
      break;
    }
    if (state.units > spawned) spawned = state.units;
    else {
      spawnFails++;
      const toast = await page
        .evaluate(() => document.querySelector('.toast, [data-testid="toast"]')?.textContent)
        .catch(() => null);
      console.log(`  spawn ${id} recusado:`, JSON.stringify(toast), '| fase:', state.phase);
    }
    if (await page.locator('[data-testid="discovery-overlay"]').isVisible().catch(() => false)) {
      await page.click('[data-testid="discovery-close"]');
      await page.waitForTimeout(250);
    }
    if (!(await page.locator('[data-testid="bestiary"]').isVisible().catch(() => false))) {
      await page.click('[data-testid="open-bestiary"]');
      await page.waitForSelector('[data-testid="bestiary"]');
    }
  }
  if (await page.locator('[data-testid="close-bestiary"]').isVisible().catch(() => false)) {
    await page.click('[data-testid="close-bestiary"]');
  }
  const st = await page.evaluate(() => window.__qa.store.getState().phase);
  if (st !== 'preparation') break;
}
await page.waitForTimeout(2500); // downloads + parses serializados da equipe

// 👀 enciclopédia aberta e rolada: todos os cards visíveis entram no palco
await page.click('[data-testid="open-bestiary"]');
await page.waitForSelector('[data-testid="bestiary"]');
for (let i = 0; i < 6; i++) {
  await page.evaluate(() => {
    const el = document.querySelector('.beast-grid') || document.querySelector('.bestiary-panel');
    if (el) el.scrollTop += 1200;
    window.scrollBy(0, 1200);
  });
  await page.waitForTimeout(500);
}
await page.screenshot({ path: join(OUT, 'bestiario.png') });
await page.click('[data-testid="close-bestiary"]');
await page.waitForTimeout(1500);

const med = await page.evaluate(() => {
  const qa = window.__qa;
  const stats = qa ? qa.cacheStats() : null;
  const heap = performance.memory ? performance.memory.usedJSHeapSize : null;
  return {
    stats,
    heapMB: heap ? Math.round(heap / 1048576) : null,
    peakUnits: window.__peak?.units ?? null,
    samples: window.__samples ?? null,
  };
});
await page.screenshot({ path: join(OUT, 'campo7.png') });

console.log('transcoder:', transcoderOk);
console.log('spawns na tela:', spawned, `(recusas: ${spawnFails}) | pico de unidades em campo:`, med.peakUnits);
if (med.samples) {
  for (const s of med.samples.slice(-10))
    console.log(`  fase=${s.phase} campo=${s.units} cache=${s.cache} ~${s.costMB}MB heap=${s.heapMB}MB`);
}
if (med.stats) {
  console.log(
    `cache: ${med.stats.count} malhas, ~${Math.round(med.stats.costBytes / 1048576)} MB estimados`,
  );
  for (const e of med.stats.entries)
    console.log(
      `  ${e.url.replace(/^.*\/assets\//, '')} users=${e.users} ~${Math.round(e.cost / 1048576)}MB`,
    );
} else {
  console.log('cache: sem __qa');
}
console.log('heap JS:', med.heapMB, 'MB');
const ruins = msgs.filter((m) =>
  /ktx|basis|glb|malha|WebGL|context|Converting|parse|undefined is not/i.test(m),
);
console.log('mensagens suspeitas:', ruins.length);
for (const m of ruins.slice(0, 12)) console.log(' ', m);
await browser.close();
