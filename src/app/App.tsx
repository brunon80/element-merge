import { Canvas } from '@react-three/fiber';
import { useEffect, useMemo, useState } from 'react';
import { unlockAudio } from '../audio/core';
import { Bestiary } from '../components/Bestiary';
import { BattleControls } from '../components/BattleControls';
import { CodexFab } from '../components/CodexFab';
import { DiscoveryOverlay } from '../components/DiscoveryOverlay';
import { HUD } from '../components/HUD';
import { InspectorPanel } from '../components/InspectorPanel';
import { MenuScreen } from '../components/MenuScreen';
import { MergePreviewPanel } from '../components/MergePreviewPanel';
import { SellFab } from '../components/SellFab';
import { ResultScreen } from '../components/ResultScreen';
import { SettingsMenu } from '../components/SettingsMenu';
import { ShopPanel } from '../components/ShopPanel';
import { ToastLayer } from '../components/ToastLayer';
import { TutorialHand } from '../components/TutorialHand';
import { TutorialPrompt } from '../components/TutorialPrompt';
import { TurboFab } from '../components/TurboFab';
import { useGameDriver } from '../hooks/useGameDriver';
import { useMusicTrack } from '../hooks/useMusicTrack';
import { CAMERA_POS } from '../game/board';
import { AdaptiveFog } from '../scene/AdaptiveFog';
import { configureKTX2Support } from '../scene/ktx2';
import { clearModelCache } from '../scene/modelPreload';
import { EcoHeartbeat } from '../scene/EcoHeartbeat';
import { BestiaryStage } from '../scene/BestiaryStage';
import { ARENA_BG, BloomGate } from '../scene/BloomGate';
import { FOREST_BG } from '../scene/ForestEnvironment';
import { ICE_BG } from '../scene/IceEnvironment';
import { VOLCANIC_BG } from '../scene/VolcanicEnvironment';
import { UNDERWATER_BG } from '../scene/UnderwaterEnvironment';
import { UNIVERSE_END_BG } from '../scene/UniverseEndEnvironment';
import { BattleScene } from '../scene/BattleScene';
import { MergeStage } from '../scene/MergeStage';
import { useGameStore } from '../store/gameStore';
import { GLBoundary } from './GLBoundary';

export function App() {
  useGameDriver();
  useMusicTrack();
  // política de autoplay: o AudioContext nasce suspenso e só acende no
  // primeiro clique/tecla (qualquer botão do menu já resolve isso)
  useEffect(() => unlockAudio(), []);
  const screen = useGameStore((s) => s.screen);
  const selectUnit = useGameStore((s) => s.selectUnit);
  const matchKey = useGameStore((s) => s.matchId);
  const activeArenaScene = useGameStore((s) => s.activeArenaScene);
  const ecoActive = useGameStore((s) => s.ecoActive);
  const seed = useMemo(() => Math.floor(Math.random() * 1e9), []);
  // 🔁 época do contexto WebGL: o `key` do canvas sobe a cada perda de
  // contexto (ver `onCreated` abaixo) — trocar o key desmonta o canvas morto
  // e o remonta com um contexto NOVO, sem recarregar a página
  const [glEpoch, setGlEpoch] = useState(0);
  // cinto de segurança do celular (a lição do OOM): se o navegador MORGER o
  // contexto WebGL do canvas (falta de memória/VRAM, troca de aba no iOS,
  // driver cochilando), o three NÃO se recupera sozinho — a tela fica preta
  // para sempre. No `onCreated` abaixo: avisa, joga o jogo no modo econômico,
  // fecha a enciclopédia (o palco dela morre junto), deita o cache de malhas
  // inteiro (a VRAM daquela época já era) e remonta o canvas pelo `key`. O
  // jogo continua na mesma aba, sem recarregar e sem perder o save.
  // `preventDefault` é o pedido de RESTAURAÇÃO: sem ele o navegador entende
  // "não preciso devolver o contexto nunca". O evento NÃO BOLHA — por isso a
  // escuta é no próprio canvas (dado pelo `onCreated`), nunca num ancestral.
  const sceneBackground =
    activeArenaScene === 'forest'
      ? FOREST_BG
      : activeArenaScene === 'ice'
        ? ICE_BG
        : activeArenaScene === 'volcanic'
          ? VOLCANIC_BG
          : activeArenaScene === 'underwater'
            ? UNDERWATER_BG
            : activeArenaScene === 'universe-end'
              ? UNIVERSE_END_BG
        : ARENA_BG;

  const inGame = screen === 'game';

  return (
    <div className="app-shell" data-screen={screen} data-eco={ecoActive ? 'on' : 'off'}>
      <GLBoundary>
        <Canvas
          key={`gl-${glEpoch}`}
          shadows
          dpr={ecoActive ? (inGame ? [1, 1.25] : [1, 1]) : [1, 2]}
          frameloop={ecoActive ? 'demand' : 'always'}
          camera={{ position: CAMERA_POS, fov: 42 }}
          onPointerMissed={() => selectUnit(null)}
          onCreated={({ gl }) => {
            // KTX2: escolhe o alvo do transcode (ASTC/ETC2/BC7) pelas extensões
            // DESTE contexto — é o único detectSupport do jogo (mesmo aparelho,
            // mesma GPU: os palcos da enciclopédia e da prévia compartilham o
            // transcoder singleton com o mesmo alvo)
            configureKTX2Support(gl);
            // cinto do OOM (ver o comentário no efeito do glEpoch): a escuta
            // mora no canvas porque `webglcontextlost` não bolha
            const canvas = gl.domElement;
            canvas.addEventListener(
              'webglcontextlost',
              (ev) => {
                ev.preventDefault();
                console.warn('[gl] contexto WebGL perdido — remontando em econômico');
                const store = useGameStore.getState();
                store.setPerfMode('eco');
                store.setBestiary(false); // o palco da enciclopédia morreu junto
                clearModelCache();
                store.pushToast(
                  'info',
                  'A GPU desligou por falta de memória. O jogo voltou no modo econômico — feche outras abas para jogar melhor.',
                );
                setGlEpoch((n) => n + 1);
              },
              { once: true },
            );
          }}
        >
          {/* fog adaptivo (ver scene/AdaptiveFog.tsx): começa sempre logo após
              a última linha do tabuleiro — QUALQUER fase/janela/zoom mantém a
              linha inimiga limpa — e tem comprimento por cenário; o antigo fog
              fixo engolia a vegetação do anel no enquadre do celular */}
          {activeArenaScene !== 'universe-end' && (
            <AdaptiveFog color={sceneBackground} variant={activeArenaScene} />
          )}
          {/* 🔋 no econômico o canvas é "demand": este batimento acorda a cena
              a 30 Hz (metade do frame de antes) sem o rAF de 60 fps */}
          {ecoActive && <EcoHeartbeat hz={30} />}
          <BattleScene
            key={matchKey ?? `menu-${seed}`}
            menuMode={!inGame}
            sceneVariant={activeArenaScene}
          />
          {/* Bloom da arena: cenário (slider próprio) + doses individuais por
              espécie/nível (modo debug). Sem bloom GLOBAL das criaturas. O
              fundo da cena passa ao clearColor do RenderPass (ver BloomGate). */}
          <BloomGate
            backgroundColor={sceneBackground}
          />
        </Canvas>
      </GLBoundary>

      {inGame && (
        <>
          <HUD />
          <CodexFab />
          <TurboFab />
          {/* 🗑 venda por arraste: só existe enquanto uma criatura está na mão
              (pulsa devagar; acelera quando o arraste para em cima dela) */}
          <SellFab />
          <InspectorPanel />
          <div className="dock">
            <ShopPanel />
            <BattleControls />
          </div>
          {/* prévia de fusões: persegue o ponteiro durante o arraste (linha 1 =
              o resultado SE SOLTAR AGORA, sempre revelado; o resto são as
              outras fusões possíveis, inéditas seladas como no bestiário) */}
          <MergePreviewPanel />
          {/* 🎓 luvinha do tutorial: faixa do passo + a mão que aponta (e que
              executa os gestos 4 e 5 pelas mesmas ações do ponteiro) */}
          <TutorialHand />
        </>
      )}

      {!inGame && <MenuScreen />}
      <TutorialPrompt />
      <ResultScreen />
      {/* palco WebGL da enciclopédia: UM contexto para todos os cards (o iOS
          perderia o canvas da batalha se cada card montasse o seu) */}
      <BestiaryStage />
      <Bestiary />
      {/* palco WebGL da prévia de fusões: um contexto único só enquanto há um
          arraste armado (igual à enciclopédia, mas mais breve ainda) */}
      <MergeStage />
      <DiscoveryOverlay />
      <SettingsMenu />
      <ToastLayer />
    </div>
  );
}
