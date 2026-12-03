import { getCurrentInstance, onMounted, onUnmounted, ref, watch } from "vue";
import type {
  RouletteItem,
  InternalRouletteItem,
} from "./roulette-image-loader";
import { convertToInternal } from "./roulette-image-loader";
import { drawWheel } from "./roulette-drawer";
import { useRouletteAnimator, UseRouletteOptions } from "./roulette-animator";
import { calculateSectorAngle, type StopPattern } from "./roulette-angle-utils";

export type { RouletteItem } from "./roulette-image-loader";

export interface RouletteAnimationProps {
  prizes: RouletteItem[];
  selectedPrize?: RouletteItem | null;
  showResult?: boolean;
}

/** ルーレットの演出(canvas への描画・画面サイズへの追従・回転と停止・景品の差し替え)。音は扱わない。 */
export function useRouletteAnimation(
  props: RouletteAnimationProps,
  opts?: UseRouletteOptions
) {
  const canvas = ref<HTMLCanvasElement | null>(null);
  let ctx: CanvasRenderingContext2D | null = null;
  let resizeObserver: ResizeObserver | null = null;

  // Audio responsibilities moved to handlers; roulette animation only handles visuals.

  let currentRouletteItems: InternalRouletteItem[] = [];

  const resizeCanvas = () => {
    if (!canvas.value || !ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.value.getBoundingClientRect();
    const logicalWidth = rect.width;
    const logicalHeight = rect.height;
    canvas.value.width = Math.round(logicalWidth * dpr);
    canvas.value.height = Math.round(logicalHeight * dpr);
    try {
      if (typeof (ctx as any).setTransform === "function") {
        (ctx as any).setTransform(dpr, 0, 0, dpr, 0, 0);
      }
    } catch (e) {
      // swallow for test environments where ctx implementations are partial
    }
  };

  const drawCallback = (rotation: number) => {
    if (ctx && canvas.value && currentRouletteItems.length > 0) {
      drawWheel(rotation, currentRouletteItems, ctx, canvas.value);
    }
  };

  const animator = useRouletteAnimator(opts, drawCallback);

  async function updateRouletteItems(
    prizes: RouletteItem[]
  ): Promise<InternalRouletteItem[]> {
    currentRouletteItems = await convertToInternal(prizes);
    drawCallback(animator.getRotation()); // initial draw
    return currentRouletteItems;
  }

  const startSpin = async (
    accelDuration: number = 1,
    targetSpeed: number = 16
  ) => {
    await animator.startSpin(accelDuration, targetSpeed);
  };

  const stopSpin = async (
    durationSec?: number,
    targetPrizeId?: string | null,
    occurrence?: number,
    pattern?: StopPattern
  ): Promise<string | null> => {
    const targetId = targetPrizeId || null;
    if (!targetId) {
      throw new Error("Target prize not specified");
    }
    if (currentRouletteItems.length === 0) {
      throw new Error("Roulette items not initialized");
    }
    const sectorAngle = calculateSectorAngle(currentRouletteItems.length);
    const result = await animator.stopSpin(
      targetId,
      currentRouletteItems,
      sectorAngle,
      durationSec || 3,
      occurrence,
      ...(pattern ? [pattern] : [])
    );
    return result;
  };

  const mountEffect = async () => {
    if (!canvas.value) return;
    ctx = canvas.value.getContext("2d");
    if (!ctx) return;
    resizeCanvas();
    resizeObserver = new ResizeObserver(() => {
      resizeCanvas();
      drawCallback(animator.getRotation());
    });
    resizeObserver.observe(canvas.value);
    const initialPrizes = (opts && opts.initialPrizes) ?? props.prizes;
    await updateRouletteItems(initialPrizes);
  };

  watch(
    () => props.prizes,
    async (newPrizes) => {
      if (newPrizes.length === 0) return;
      await updateRouletteItems(newPrizes);
    },
    { immediate: false }
  );

  const unmountEffect = async () => {
    animator.dispose();
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
  };

  if (getCurrentInstance()) {
    onMounted(mountEffect);
    onUnmounted(unmountEffect);
  }

  return {
    canvas,
    startSpin,
    stopSpin,
    dispose: unmountEffect,
    spinning: animator.spinning,
    updatePrizes: updateRouletteItems,
    getInternalItems: () => currentRouletteItems.slice(),
    // audio handled by handlers
  };
}
