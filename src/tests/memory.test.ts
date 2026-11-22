// 🧠 Orçamento de memória (novidade 22/nov/2026 — OOM no celular). O crash
// "quebra e reinicia" vinha das texturas: os GLB desciam com PNG cru (680 MB
// de VRAM decodificados) e o cache do modelPreload nunca esvaziava. A cura tem
// três peças — KTX2 nos GLBs, LRU com refcount no carregador, e cinto de
// perda de contexto no App. jsdom não roda WebGL, então este arquivo cobre a
// LÓGICA pura (retain/release, estado do cache) e pinos estáticos da fiação,
// no estilo do perf.test.ts. O efeito VIVO é conferido nas sondas.
import PreloadSource from '../scene/modelPreload.ts?raw';
import Ktx2Source from '../scene/ktx2.ts?raw';
import AppSource from '../app/App.tsx?raw';
import MeshViewerSource from '../../mesh-viewer.html?raw';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, vi } from 'vitest';
import {
  cacheStats,
  clearModelCache,
  retainModel,
  getLoadProgress,
} from '../scene/modelPreload';

// A rede do teste É UMA PIADA: fetch sempre falha, os retries vivem sob
// timers falsos, e o `clearModelCache` do afterEach marca as entradas mortas
// ANTES do último relógio avançar — o backoff acorda, vê `dead` e sai fora
// sem tentar de novo. Sem isso, a fila de retry do jsdom vazaria rejeições
// para os outros arquivos de teste.
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.reject(new Error('sem rede no jsdom'))),
  );
});
afterEach(() => {
  clearModelCache();
  vi.runOnlyPendingTimers(); // acorda o backoff pendente: vê `dead`, não tenta
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('os GLBs da linha são Basis/KTX2 (não PNG cru)', () => {
  // varre src/models e exige KHR_texture_basisu em cada GLB — se alguém
  // voltar a commitar um GLB com PNG, o teste grita antes do celular chorar
  test('todos os GLBs declaram KHR_texture_basisu', () => {
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith('.glb')) files.push(p);
      }
    };
    walk('src/models');
    expect(files.length).toBeGreaterThanOrEqual(30);
    for (const f of files) {
      const buf = readFileSync(f);
      expect(buf.toString('ascii', 0, 4), `${f} não é glTF`).toBe('glTF');
      const jsonLen = buf.readUInt32LE(12);
      const json = buf.toString('utf8', 20, 20 + jsonLen);
      expect(json, `${f} continua com textura PNG crua`).toContain('KHR_texture_basisu');
    }
  });

  test('o transcoder Basis mora em public/basis (commitado, não de node_modules)', () => {
    for (const f of ['basis_transcoder.js', 'basis_transcoder.wasm']) {
      expect(readFileSync(join('public/basis', f)).length).toBeGreaterThan(1000);
    }
  });
});

describe('o carregador segura e solta malhas (refcount do LRU)', () => {
  // jsdom não faz fetch de GLB de verdade; os pinos abaixo são de CÓDIGO, e a
  // contabilidade de retain/release é testada na função pura
  test('retainModel devolve soltar idempotente', () => {
    const release = retainModel('teste://malha.glb');
    release();
    release(); // soltar duas vezes não afunda o contador
    expect(cacheStats().count).toBeGreaterThanOrEqual(1);
    clearModelCache();
    expect(cacheStats().count).toBe(0);
  });

  test('os figurinos seguram a malha montada', () => {
    // todo figurino que lê o GLB (readModel) também segura (useRetainModel) —
    // sem isso o LRU descartaria a malha debaixo do figurino montado
    const rigs = readdirSync('src/scene').filter(
      (f) => f.includes('MeshRig') && f.endsWith('.tsx'),
    );
    for (const f of rigs) {
      const src = readFileSync(join('src/scene', f), 'utf8');
      if (!src.includes('readModel(')) continue;
      expect(src, `${f} lê a malha mas não segura (useRetainModel ausente)`).toContain(
        'useRetainModel(',
      );
    }
  });

  test('o carregador tem teto, descarte com dispose e esvaziamento total', () => {
    expect(PreloadSource).toMatch(/CACHE_BUDGET_BYTES\s*=\s*\d+\s*\*\s*1024\s*\*\s*1024/);
    expect(PreloadSource).toContain('function enforceBudget');
    expect(PreloadSource).toContain('function disposeGltf');
    expect(PreloadSource).toContain('export function clearModelCache');
    // o descarte só pega malha ÓRFÃ (figurino montado é intocável)
    expect(PreloadSource).toContain('e.users > 0');
  });

  test('o parse vem pelo KTX2Loader singleton (GLB Basis exige)', () => {
    expect(PreloadSource).toContain('setKTX2Loader(getKTX2Loader())');
    // o caminho do transcoder respeita o subcaminho do Pages (BASE_URL)
    expect(Ktx2Source).toContain('setTranscoderPath(`${import.meta.env.BASE_URL}basis/`)');
  });
});

describe('cinto de perda de contexto no App', () => {
  test('o canvas da batalha detecta o alvo KTX2 no onCreated', () => {
    expect(AppSource).toContain('configureKTX2Support(gl)');
  });
  test('contexto perdido: eco + cache no chão + remonte pelo key', () => {
    expect(AppSource).toContain("addEventListener(\n              'webglcontextlost'");
    expect(AppSource).toContain('ev.preventDefault()');
    expect(AppSource).toContain("setPerfMode('eco')");
    expect(AppSource).toContain('clearModelCache()');
    expect(AppSource).toContain('setGlEpoch');
    expect(AppSource).toContain('key={`gl-${glEpoch}`}');
  });
  test('o viewer offline de malha também fala KTX2', () => {
    expect(MeshViewerSource).toContain('setKTX2Loader');
  });
  test('getLoadProgress nunca rejeita (o selo de invocação lê a cada frame)', () => {
    const p = getLoadProgress('teste://inexistente.glb');
    expect(['loading', 'retrying']).toContain(p.state);
    clearModelCache();
    // o retry em backoff do ensure acima fica solto no vácuo do jsdom: nada
    // aqui espera por ele — o teste só jura que a régua devolve estado sanco
  });
});
