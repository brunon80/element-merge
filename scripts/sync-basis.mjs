// Sincroniza o transcoder Basis (WASM+JS) do pacote `three` para
// `public/basis/`, onde o KTX2Loader do jogo procura (scene/ktx2.ts monta o
// caminho `<BASE_URL>basis/`). Rodar depois de atualizar o `three` — e
// deixar os arquivos commitados para o build do GitHub Pages.
// Uso: npm run assets:basis
import { cpSync } from 'node:fs';

cpSync('node_modules/three/examples/jsm/libs/basis', 'public/basis', {
  recursive: true,
  filter: (src) => /\.(js|wasm)$/.test(src),
});
console.log('public/basis/ atualizado a partir do pacote three');
