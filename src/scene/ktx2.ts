/**
 * Carregador KTX2 da linha "modelos 3D" — a malha GLB não desce mais com
 * textura PNG crua: os 32 GLBs vêm com texturas Basis Universal (KHR_texture_-
 * basisu, ETC1S) que o navegador TRANSCODE na hora do upload para o formato
 * nativo da GPU do aparelho (ASTC no iPhone/celular moderno, ETC2 no Android,
 * BC7 no desktop). É o freio da memória que estourava o orçamento da aba no
 * celular: 26 texturas 2048² + 18 1024² em RGBA custavam ~680 MB de VRAM (e o
 * three ainda segurava a cópia decodificada no heap); transcoded, o lote todo
 * cabe em ~70–100 MB por contexto.
 *
 * REGRA DA CASA: o `KTX2Loader` é UM singleton — o transcoder WASM (copiado de
 * `three/examples/jsm/libs/basis` para `public/basis/` por `npm run assets:-
 * basis`) só existe uma vez na página. `configureKTX2Support(gl)` escolhe o
 * alvo do transcode (ASTC/ETC2/BC7) pelas extensões do contexto da BATALHA, no
 * `onCreated` do App — é o único call do jogo: os palcos da enciclopédia e da
 * prévia rodam no MESMO aparelho (mesma GPU, mesmo alvo) e compartilham o
 * singleton com as texturas já transcodeadas pelo `modelPreload`. O call
 * acontece antes de qualquer GLB ser parseado (o canvas da batalha nasce na
 * abertura; as malhas só descem depois).
 */
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import type * as THREE from 'three';

let loader: KTX2Loader | null = null;

/** o singleton (inocente de renderizador até o primeiro `configureKTX2Support`) */
export function getKTX2Loader(): KTX2Loader {
  if (!loader) {
    // `BASE_URL` cobre o subcaminho do GitHub Pages (/element-merge/) e o '/'
    // do dev — o transcoder mora em `<base>/basis/` (ver public/basis/).
    loader = new KTX2Loader().setTranscoderPath(`${import.meta.env.BASE_URL}basis/`);
  }
  return loader;
}

/** escolhe o alvo do transcode (ASTC/ETC2/BC7) pelas extensões deste
 *  contexto. Chamar de novo com outro renderizador é LÍCITO — mas no jogo só
 *  o canvas da batalha chama (mesma GPU serve os três contextos) */
export function configureKTX2Support(renderer: THREE.WebGLRenderer): void {
  getKTX2Loader().detectSupport(renderer);
}
