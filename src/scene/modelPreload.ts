/**
 * Carregador sob demanda das malhas da linha "modelos 3D" — O FIM DA TROCA
 * COM TRAVA (a lição do spawn: o GLB caía no colo do campo, o figurino antigo
 * subia de fallback, e quando o download terminava o board ENGASGAVA para
 * parsear e trocar o bicho na frente do jogador).
 *
 * As regras da casa:
 *  1. NADA de baixar tudo na abertura — só desce o que o campo vai mostrar
 *     (ou o que a loja/prévia/bestiário AVISAREM que vem, via `ensureModel`);
 *  2. `readModel(url)` nunca devolve "meio GLB": sem cache, ele THROWS na
 *     promise do download e o `Suspense` do dispatcher segura o buraco com o
 *     SELO PROCEDURAL DE INVOCÇÃO (`scene/SummonFX.tsx`) — nunca o monstro
 *     antigo;
 *  3. a promise arremessada NUNCA rejeita: se a rede cair, este módulo tenta
 *     sozinho (backoff exponencial) e, quando conseguir, o React acorda o
 *     ramo suspenso sozinho também — sem crash de error boundary no meio da
 *     partida;
 *  4. o pedágio do `GLTFLoader.parse` (bloqueia a main thread) é SERIALIZADO
 *     numa fila de promises: dois GLBs nunca são parseados colados no mesmo
 *     frame, e entre um parse e outro o board respira (o yield no fim da
 *     fila deixa o navegador pintar);
 *  5. ORÇAMENTO + LRU (a lição do OOM no celular): cada malha parseada tem o
 *     peso estimado somado ao total do cache; quando o teto estoura, o
 *     carregador DESCARTA (com `dispose()` de textura/geometria/material) a
 *     malha mais antiga que NINGUÉM está segurando. Segurar se dá pelo
 *     `useRetainModel` do figurino montado (campo, card do bestiário, prévia
 *     de fusão) — o card que saiu da tela e o bicho que morreu devolvem a
 *     malha ao monte. Sem o teto o cache crescia para sempre (bestiário
 *     rolado + loja + exércitos de várias partidas na mesma aba) e o celular
 *     matava a aba por falta de memória — o jogo "quebrava e reinicia".
 *
 * As texturas dos GLBs da linha vêm comprimidas em Basis Universal (ETC1S,
 * `KHR_texture_basisu`): o `KTX2Loader` singleton (scene/ktx2.ts) transcode
 * no upload para o formato nativo da GPU do aparelho (ASTC/ETC2/BC7). É por
 * isso que todo `GLTFLoader` daqui já sai amarrado nele.
 */
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { useEffect } from 'react';
import * as THREE from 'three';
import { getKTX2Loader } from './ktx2';

export type ModelState = 'loading' | 'parsing' | 'retrying' | 'ready';

interface Entry {
  url: string;
  gltf: GLTF | null;
  state: ModelState;
  bytes: number; // bytes baixados na tentativa atual (para o selo mostrar)
  size: number; // content-length do GLB (0 = desconhecido)
  attempt: number;
  promise: Promise<void>; // resolve só quando gltf != null; NUNCA rejeita
  users: number; // figurinos montados segurando a malha (`useRetainModel`)
  usedAt: number; // relógio do LRU (ms): retocado a cada pedido/retentida
  cost: number; // peso estimado no RAM/GPU (0 enquanto não parseou)
  dead: boolean; // descartado pelo orçamento: a fila de retry para de insistir
}

const entries = new Map<string, Entry>();

/** Teto do cache em bytes (peso estimado). Estimativa GROSSEIRA de propósito:
 *  o objetivo é o cinto de segurança contra crescimento sem-fim (o bestiário
 *  rolando o catálogo inteiro, partidas atrás de partidas na mesma aba), não
 *  a contabilidade exata da VRAM — que o navegador gerencia por fora. Com os
 *  GLBs em Basis, o catálogo inteiro (~32 malhas, ~60 MB estimados) cabe
 *  abaixo do teto: o descarte só entra em ação quando o catálogo crescer
 *  além do bolso do aparelho (ou se alguém voltar a enfiar PNG 2K no GLB). */
const CACHE_BUDGET_BYTES = 96 * 1024 * 1024;

/** fila do pedágio do parse (regra 4): cada parse entra no rabo da anterior */
let parseTail: Promise<unknown> = Promise.resolve();

function queueParse(buf: ArrayBuffer): Promise<GLTF> {
  const run = () =>
    new Promise<GLTF>((resolve, reject) => {
      const loader = new GLTFLoader();
      // KTX2: os GLBs da linha trazem texturas Basis (KHR_texture_basisu) —
      // sem o loader amarrado o parse reclama da extensão e a malha vem muda
      loader.setKTX2Loader(getKTX2Loader());
      loader.parse(buf, '', resolve, (ev: { message?: string }) =>
        reject(new Error(ev?.message ?? String(ev))),
      );
    });
  // entra na fila mesmo se o vizinho de cima falhou (senão a fila engargala)
  const task = parseTail.then(run, run);
  parseTail = task.then(
    () => undefined,
    () => undefined,
  );
  return task;
}

async function fetchBytes(
  url: string,
  onBytes: (got: number, total: number) => void,
): Promise<ArrayBuffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} em ${url}`);
  const total = Number(res.headers.get('content-length')) || 0;
  if (res.body && total > 0) {
    // leitura em stream só para o selo encher o arco de invocação com o
    // progresso REAL do download (sem isso o arco seria adivinhação)
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      got += value.byteLength;
      onBytes(got, total);
    }
    const out = new Uint8Array(got);
    let o = 0;
    for (const c of chunks) {
      out.set(c, o);
      o += c.byteLength;
    }
    return out.buffer;
  }
  const buf = await res.arrayBuffer();
  onBytes(buf.byteLength, buf.byteLength);
  return buf;
}

/** peso estimado de uma malha parseada: vértices + texturas (mips ≈ +33%).
 *  Grosseira e defensiva de propósito — serve para o LRU, não para auditoria */
function estimateCost(gltf: GLTF): number {
  let bytes = 0;
  const seenGeo = new Set<number>();
  const seenTex = new Set<number>();
  gltf.scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const geo = mesh.geometry;
    if (geo && !seenGeo.has(geo.id)) {
      seenGeo.add(geo.id);
      for (const name of Object.keys(geo.attributes)) {
        bytes += geo.attributes[name].array.byteLength;
      }
      if (geo.index) bytes += geo.index.array.byteLength;
    }
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) {
      if (!m) continue;
      const sm = m as THREE.MeshStandardMaterial;
      for (const tex of [sm.map, sm.emissiveMap, sm.normalMap, sm.roughnessMap, sm.metalnessMap]) {
        if (!tex || seenTex.has(tex.id)) continue;
        seenTex.add(tex.id);
        const img = tex.image as unknown;
        if (!img) continue;
        const mip = (tex as unknown as { mipmaps?: ArrayBufferView[] }).mipmaps;
        if (Array.isArray(mip) && mip.length) {
          // CompressedTexture (KTX2): `image` é só {width,height} — o payload
          // mora TODO no array `mipmaps` (base + cadeia de mips, ≈ +33%). Na
          // GPU o transcode abre em BC7/ETC2/ASTC, ~1 byte/px — o payload
          // ETC1S (~0,25 B/px) ×4 cobre a ordem disso
          let n = 0;
          for (const level of mip) {
            const bl = level?.byteLength;
            if (typeof bl === 'number') n += bl;
          }
          bytes += n * 4;
        } else if (ArrayBuffer.isView(img)) {
          bytes += img.byteLength * 4; // KTX2 cru sem cadeia de mips explícita
        } else if (typeof (img as { width?: number }).width === 'number') {
          const w = (img as { width: number }).width;
          const h = (img as { height: number }).height ?? w;
          // bitmap decodificado (PNG legado, se algum GLB voltar cru)
          bytes += w * h * 4 * 1.33;
        }
      }
    }
  });
  return Math.round(bytes);
}

/** devolve a malha ao mar: texturas/geometrias/materiais descartados. Os
 *  figurinos montados têm MATERIAIS próprios (clones) e por isso o LRU só
 *  descarta entrada com `users === 0` — aqui ninguém está olhando para nada */
function disposeGltf(gltf: GLTF): void {
  const seenGeo = new Set<number>();
  const seenTex = new Set<number>();
  gltf.scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (mesh.geometry && !seenGeo.has(mesh.geometry.id)) {
      seenGeo.add(mesh.geometry.id);
      mesh.geometry.dispose();
    }
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) {
      if (!m) continue;
      const sm = m as THREE.MeshStandardMaterial;
      for (const tex of [sm.map, sm.emissiveMap, sm.normalMap, sm.roughnessMap, sm.metalnessMap]) {
        if (tex && !seenTex.has(tex.id)) {
          seenTex.add(tex.id);
          tex.dispose();
        }
      }
      m.dispose();
    }
  });
}

/** regra 5: sopra o cache quando o teto estoura, do mais antigo (e órfão)
 *  para o mais novo; se não há órfão para sacrificar, o teto espera (um
 *  campo inteiro com cada figurino montado pode sim passar do teto — o
 *  navegador é quem manda no fim das contas) */
function enforceBudget(): void {
  let total = 0;
  for (const e of entries.values()) total += e.cost;
  while (total > CACHE_BUDGET_BYTES) {
    let victim: Entry | null = null;
    for (const e of entries.values()) {
      if (e.users > 0 || !e.gltf || e.dead) continue;
      if (!victim || e.usedAt < victim.usedAt) victim = e;
    }
    if (!victim?.gltf) return;
    total -= victim.cost;
    disposeGltf(victim.gltf);
    victim.dead = true;
    victim.gltf = null;
    victim.cost = 0;
    entries.delete(victim.url);
    console.info(`[malha] orçamento estourou: descartei ${victim.url}`);
  }
}

async function run(entry: Entry): Promise<void> {
  entry.state = 'loading';
  entry.bytes = 0;
  try {
    const buf = await fetchBytes(entry.url, (got, total) => {
      entry.bytes = got;
      if (total) entry.size = total;
    });
    if (entry.dead) return; // descartado enquanto a rede remexia: fora
    entry.state = 'parsing';
    const gltf = await queueParse(buf);
    if (entry.dead) {
      // entrou tarde demais (o orçamento já passou por cima): descarta o que
      // a fila acabou de parsear em vez de recolocar no cache
      disposeGltf(gltf);
      return;
    }
    entry.gltf = gltf;
    entry.cost = estimateCost(gltf);
    entry.state = 'ready';
    entry.bytes = entry.size;
    entry.attempt = 0;
    enforceBudget();
  } catch (err) {
    // NUNCA rejeita (regra 3): o `Suspense` suspenso nesta promise não tem
    // error boundary próprio e a partida morria inteira. Caiu, recomeça com
    // backoff — o selo continua no buraco, só que em ponto de interrogação.
    if (entry.dead) return;
    console.warn(`[malha] download/parse falhou (${entry.url}):`, err);
    entry.state = 'retrying';
    entry.bytes = 0;
    const delay = Math.min(20000, 1500 * 2 ** entry.attempt);
    entry.attempt += 1;
    await new Promise<void>((r) => setTimeout(r, delay));
    return run(entry);
  }
}

function ensure(url: string): Entry {
  let e = entries.get(url);
  if (!e) {
    e = {
      url,
      gltf: null,
      state: 'loading',
      bytes: 0,
      size: 0,
      attempt: 0,
      promise: Promise.resolve(),
      users: 0,
      usedAt: Date.now(),
      cost: 0,
      dead: false,
    };
    e.promise = run(e);
    entries.set(url, e);
  }
  return e;
}

/**
 * Pré-baixa avisada: loja, prévia de fusão, bestiário — quem sabe que a malha
 * VEM chama aqui e o download larga na frente. Idempotente e silencioso.
 */
export function ensureModel(url: string): void {
  void ensure(url);
}

/**
 * O figurino lê a malha por aqui (dentro do `Suspense`): sem cache, arremessa
 * a promise do download e o dispatcher segura o buraco com o selo de
 * invocação — quando a promise resolve, o React remonta o figurino em mesh.
 */
export function readModel(url: string): GLTF {
  const e = ensure(url);
  e.usedAt = Date.now(); // em uso: empurra para o topo da fila do LRU
  if (e.gltf) return e.gltf;
  throw e.promise;
}

/**
 * Segura a malha enquanto um figurino está montado (contato com a regra 5):
 * devolve a função de soltar (idempotente). Quem quer o gancho pronto do
 * React usa `useRetainModel` abaixo.
 */
export function retainModel(url: string): () => void {
  const e = ensure(url);
  e.users += 1;
  e.usedAt = Date.now();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    e.users -= 1;
    e.usedAt = Date.now();
  };
}

/**
 * O figurino montado AVISA que está segurando a malha (campo, card do
 * bestiário, prévia de fusão): enquanto houver figurino, o orçamento LRU
 * JAMAIS descarta a entrada — o `dispose()` só acontece quando o último
 * monte dela sai de cena. Chamar DENTRO do componente que chamou
 * `readModel` (mesma posição na ordem dos hooks a cada render).
 */
export function useRetainModel(url: string): void {
  useEffect(() => retainModel(url), [url]);
}

/** estado atual do cache (sonda de QA / console): qts GLBs e o peso estimado */
export function cacheStats(): {
  count: number;
  costBytes: number;
  entries: { url: string; users: number; cost: number }[];
} {
  let costBytes = 0;
  const entries: { url: string; users: number; cost: number }[] = [];
  for (const e of entries0()) {
    costBytes += e.cost;
    entries.push({ url: e.url, users: e.users, cost: e.cost });
  }
  return { count: entries.length, costBytes: Math.round(costBytes), entries };
}

function entries0(): IterableIterator<Entry> {
  return entries.values();
}

/**
 * Esvazia o cache INTEIRO (contexto WebGL perdido — ver o fallback no App):
 * contexto morto = toda a VRAM alocada já era; as entradas viram pó e o
 * download recomeça quando a cena renascer no canvas novo.
 */
export function clearModelCache(): void {
  for (const e of entries.values()) {
    e.dead = true;
    if (e.gltf) disposeGltf(e.gltf);
    e.gltf = null;
    e.cost = 0;
  }
  entries.clear();
}

/**
 * Régua do selo: quanto deste GLB já chegou (lida a cada frame pelo
 * `SummonFX`, sem subscription — o selo já gira no useFrame dele).
 */
export function getLoadProgress(url: string): { state: ModelState; fraction: number } {
  const e = ensure(url);
  const fraction = e.gltf ? 1 : e.size > 0 ? Math.min(1, e.bytes / e.size) : 0;
  return { state: e.state, fraction };
}
