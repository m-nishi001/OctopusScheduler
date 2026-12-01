<template>
  <MainLayout>
    <Loader v-if="isLoading" label="読み込み中..." />
    <div v-if="!isLoading && !fadeOut" class="result-content jp-stage" data-testid="result-screen">
      <div class="jp-rays" aria-hidden="true"></div>
      <h2 class="result-title jp-gold-text">抽選結果</h2>
      <p v-if="winners.length === 0" class="result-empty" data-testid="result-empty">まだ当選者はいません</p>
      <ul v-else ref="listElement" class="jp-winner-list" :style="gridStyle" data-testid="result-list">
        <li v-for="winner in winners" :key="winner.id" :class="winnerClass(winner)">
          <img v-if="winner.photo" :src="winner.photo" class="winner-photo" alt="" />
          <span v-else class="winner-photo winner-initial" aria-hidden="true">{{ initialOf(winner.name) }}</span>
          <span class="winner-text">
            <span class="winner-name">{{ winner.name }}</span>
            <span v-if="winner.prize" class="winner-prize">{{ winner.prize }}</span>
          </span>
        </li>
      </ul>
      <div v-if="specialWinner || lowestWinner" class="result-notes">
        <span v-if="specialWinner" class="special-winner">最高ランク景品の当選者: {{ specialWinner?.name }}</span>
        <span v-if="lowestWinner" class="lowest-winner">最低ランク景品の当選者: {{ lowestWinner?.name }}</span>
      </div>
      <p class="result-hint">Enterキーでエンディング画面へ</p>
    </div>
    <transition name="fade-black">
      <div v-if="fadeOut" class="fade-black"></div>
    </transition>
  </MainLayout>
</template>

<script lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from 'vue';
import { DrawStoreProvider } from '@control/draw/draw-store-provider';
import MainLayout from '../common/main-layout.vue';
import Loader from '../common/loader.vue';
import { useRouter } from 'vue-router';
import { useJackpotSession } from '../../composables/use-jackpot-session';
import { useJackpotFinale } from '../../composables/use-jackpot-finale';
import { container } from 'tsyringe';
import { pickRankWinners } from './rank-winners';
import { computeResultGridLayout, RESULT_LINE_HEIGHT } from './result-grid-layout';
import { ScreenSettingsService } from '@control/screen-config/screen-settings-service';
import { MemberPhotoCache } from '@octopus/accounts';
import { nextScreen, SCREEN_PATH } from '@model/screen-flow';
import { ResultScreenSetting } from '@model/screen-config/result-screen-setting';
import { useScreenSound } from '../../composables/use-screen-sound';
import '../../theme/jackpot-theme.css';

export default {
  name: 'ResultView',
  components: { MainLayout, Loader },
  setup() {
    const router = useRouter();
    const session = useJackpotSession();
    useJackpotFinale();
    const isLoading = ref(true);
    const winners = ref<any[]>([]);
    const specialWinner = ref<any | undefined>(undefined);
    const lowestWinner = ref<any | undefined>(undefined);
    const resultConfig = ref<ResultScreenSetting | null>(null);

    const screenSound = useScreenSound();
    /** 画面が出てから BGM を鳴らし始めるまでの待ち（ミリ秒）。 */
    const BGM_DELAY_MS = 1200;

    const screenSettingsService = container.resolve(ScreenSettingsService);
    const photoCache = container.resolve(MemberPhotoCache);
    const drawStores = container.resolve(DrawStoreProvider);
    const fetchResults = async () => {
      try {
        const results = await drawStores.current().results();
        const config = await screenSettingsService.fetchScreenSetting('result', 'result-screen-settings');
        resultConfig.value = (config as ResultScreenSetting) ?? new ResultScreenSetting("");
        void screenSound.play(resultConfig.value.resultBgm, BGM_DELAY_MS);

        // 当選者の写真は、共通の名簿の写真キャッシュから(まとめて読む。取れなければ頭文字のアバター)
        await photoCache.ensure(results.map(r => r.wonMember?.photo));
        winners.value = results.filter(r => r.wonMember).map(r => ({ ...r.wonMember!, prize: r.wonPrize ? r.wonPrize.name : '', id: r.wonMember!.id, photo: photoCache.get(r.wonMember!.photo) }));
        // 当たった景品のランクで決める(最高ランクの景品の当選者 = 特別表示、最低ランクの景品の当選者 = 最低表示)
        const { special, lowest } = pickRankWinners(results);
        specialWinner.value = special;
        lowestWinner.value = lowest;
      } finally {
        isLoading.value = false;
      }
    };
    onMounted(() => {
      fetchResults();
    });

    const fadeOut = ref(false);
    /** Enter のあとの、次の画面へ移るまでの待ち。画面を離れたら消す(離れたあとに勝手に遷移しない)。 */
    let leaveTimer: ReturnType<typeof setTimeout> | undefined;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && !fadeOut.value) {
        fadeOut.value = true;
        leaveTimer = setTimeout(() => {
          router.push(session.to(SCREEN_PATH[nextScreen('result', { demoDraw: true, entry: false })!]));
        }, 1200);
      }
    };
    onMounted(() => window.addEventListener('keydown', handleKey));
    onUnmounted(() => {
      window.removeEventListener('keydown', handleKey);
      clearTimeout(leaveTimer);
    });

    // 当選者の全員を1画面に収める。見出しや注記を除いた一覧の枠の大きさを測り、列の数とカード・文字の大きさを決める
    const listElement = ref<HTMLElement | null>(null);
    const listArea = ref({ width: window.innerWidth, height: window.innerHeight });
    const listObserver = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 0 && rect.height > 0) listArea.value = { width: rect.width, height: rect.height };
    });
    watch(listElement, (element) => {
      listObserver.disconnect();
      if (element) listObserver.observe(element);
    });
    onUnmounted(() => listObserver.disconnect());

    const gridStyle = computed(() => {
      const layout = computeResultGridLayout(winners.value.length, listArea.value.width, listArea.value.height);
      return {
        '--grid-cols': String(layout.cols),
        '--grid-gap': `${layout.gap}px`,
        '--card-height': `${layout.cardHeight}px`,
        '--card-pad': `${layout.cardPad}px`,
        '--card-border': `${layout.cardBorder}px`,
        '--photo-size': `${layout.photoSize}px`,
        '--name-size': `${layout.nameSize}px`,
        '--prize-size': `${layout.prizeSize}px`,
        '--line-height': String(RESULT_LINE_HEIGHT),
      };
    });

    const winnerClass = (winner: any) => {
      if (specialWinner.value && winner.id === specialWinner.value.id) return 'jp-winner-item special';
      if (lowestWinner.value && winner.id === lowestWinner.value.id) return 'jp-winner-item lowest';
      return 'jp-winner-item';
    };

    const initialOf = (name: string) => Array.from(name ?? '')[0] ?? '?';

    return { isLoading, winners, specialWinner, lowestWinner, fadeOut, winnerClass, initialOf, listElement, gridStyle };
  },
};
</script>

<style scoped>
.result-content {
  position: relative;
  width: 100%;
  height: 100vh;
  box-sizing: border-box;
  padding: 2.5vh 3vw;
  display: flex;
  flex-direction: column;
  align-items: center;
  overflow: hidden;
  transition: opacity 1.2s;
}

.result-content>*:not(.jp-rays) {
  position: relative;
  z-index: 1;
}

.result-title {
  margin: 0 0 1.5vh;
  font-size: clamp(1.6rem, min(5vw, 6.5vh), 4rem);
  line-height: 1.2;
  font-weight: 900;
  letter-spacing: 0.3em;
  text-indent: 0.3em;
}

.result-empty {
  margin: 80px 0;
  color: var(--jp-text);
  font-size: 1.6rem;
  opacity: 0.8;
}

/* 見出しと注記を除いた残り全部を一覧の枠にする。列の数と大きさは result-grid-layout.ts で、全員が収まるように決める */
.jp-winner-list {
  list-style: none;
  padding: 8px;
  margin: 0 0 1vh;
  width: 100%;
  box-sizing: border-box;
  flex: 1 1 0;
  min-height: 0;
  overflow: hidden;
  display: grid;
  grid-template-columns: repeat(var(--grid-cols), minmax(0, 1fr));
  grid-auto-rows: var(--card-height);
  gap: var(--grid-gap);
  align-content: center;
}

.jp-winner-item {
  display: flex;
  align-items: center;
  gap: var(--card-pad);
  min-width: 0;
  overflow: hidden;
  box-sizing: border-box;
  padding: var(--card-pad) calc(var(--card-pad) + 4px);
  border-radius: 16px;
  border: var(--card-border) solid rgba(255, 213, 74, 0.55);
  background: linear-gradient(135deg, rgba(110, 10, 26, 0.85), rgba(18, 5, 8, 0.9));
  color: var(--jp-text);
  box-shadow: 0 4px 18px rgba(0, 0, 0, 0.5);
}

.winner-photo {
  flex: 0 0 var(--photo-size);
  width: var(--photo-size);
  height: var(--photo-size);
  box-sizing: border-box;
  border-radius: 50%;
  object-fit: cover;
  border: var(--card-border) solid var(--jp-gold);
}

.winner-initial {
  display: grid;
  place-items: center;
  background: var(--jp-red-deep);
  color: var(--jp-gold-light);
  font-size: calc(var(--photo-size) * 0.45);
  line-height: 1;
  font-weight: 900;
}

.winner-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.winner-name,
.winner-prize {
  line-height: var(--line-height);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.winner-name {
  font-size: var(--name-size);
  font-weight: 800;
}

.winner-prize {
  color: var(--jp-gold);
  font-size: var(--prize-size);
  font-weight: 700;
}

/* 最高ランク / 最低ランクの景品の当選者は金・銀で目立たせる */
.special {
  border-color: var(--jp-gold);
  box-shadow: var(--jp-glow);
}

.lowest {
  border-color: #cfd8e3;
}

.result-notes {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px 32px;
  margin-bottom: 8px;
  font-weight: 800;
}

.special-winner {
  color: var(--jp-gold);
}

.lowest-winner {
  color: #cfd8e3;
}

.result-hint {
  margin: 0;
  color: var(--jp-gold-light);
  opacity: 0.8;
  font-weight: 700;
}

.fade-black {
  position: fixed;
  inset: 0;
  background: #000;
  opacity: 0.85;
  z-index: 9999;
  transition: opacity 1.2s;
}

.fade-black-enter-active,
.fade-black-leave-active {
  transition: opacity 1.2s;
}

.fade-black-enter-from,
.fade-black-leave-to {
  opacity: 0;
}

.fade-black-enter-to,
.fade-black-leave-from {
  opacity: 0.85;
}
</style>
