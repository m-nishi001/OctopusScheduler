import { ref } from "vue";
import { InternalRouletteItem } from "./roulette-image-loader";
import {
  calculateTargetRotation,
  calculateTotalRotation,
  calculateAcceleratedRotation,
  calculateDeceleratedRotationCalc,
  calculatePatternRotation,
  STOP_PATTERN_DURATION_FACTOR,
  StopPattern,
} from "./roulette-angle-utils";

export type UseRouletteOptions = {
  raf?: (cb: FrameRequestCallback) => number;
  cancelRaf?: (id: number) => void;
  now?: () => number;
  emitDelayMs?: number;
  initialPrizes?: InternalRouletteItem[];
  /** 初期の回転角(ラジアン)。未指定なら乱数で決める(回転前から当選位置が分からないように)。 */
  initialRotation?: number;
  /** 乱数(テスト用)。既定は Math.random。 */
  rng?: () => number;
};

/** ルーレットの回転のアニメーション。フレームごとに加速 → 一定 → 減速して、指定した景品で止める。 */
export function useRouletteAnimator(
  opts?: UseRouletteOptions,
  drawCallback?: (rotation: number) => void
) {
  // テスト用実装開始
  // When multiple stopSpin calls happen, keep a reference to the
  // pending stop resolver so a subsequent stopSpin can resolve the
  // previous Promise immediately (the tests expect earlier promises
  // to complete even if superseded).
  let pendingStopResolve: ((value: string | null) => void) | null = null;
  let pendingStopTargetId: string | null = null;
  // テスト用実装終了

  const spinning = ref(false);

  let animationId: number | null = null;
  let currentRotation = opts?.initialRotation ?? (opts?.rng ?? Math.random)() * Math.PI * 2;
  let currentSpeedValue = 0;

  const raf = opts?.raf ?? globalThis.requestAnimationFrame.bind(globalThis);
  const cancelRaf =
    opts?.cancelRaf ?? globalThis.cancelAnimationFrame.bind(globalThis);
  const nowFn = opts?.now ?? (() => performance.now());

  /** 破棄した(画面を離れた)。以降は回さない。 */
  let disposed = false;

  /** 描画を止め、止まるのを待っている呼び出しを null で終わらせる(宙に浮かせない)。 */
  const dispose = () => {
    disposed = true;
    if (animationId !== null) cancelRaf(animationId);
    animationId = null;
    const resolve = pendingStopResolve;
    pendingStopResolve = null;
    pendingStopTargetId = null;
    resolve?.(null);
    spinning.value = false;
  };

  const startSpin = async (
    accelDuration: number = 2,
    targetSpeed: number = 2
  ) => {
    if (disposed) return;
    spinning.value = true;
    currentSpeedValue = 0;

    const accelerationDuration = accelDuration;
    const accelerationStartTime = nowFn();
    let lastTime = accelerationStartTime;
    const animate = () => {
      const now = nowFn();
      const deltaTime = (now - lastTime) / 1000;
      lastTime = now;
      const elapsed = (now - accelerationStartTime) / 1000;
      const { deltaRotation, acceleratedSpeed } = calculateAcceleratedRotation(
        elapsed,
        accelerationDuration,
        targetSpeed,
        deltaTime
      );
      currentRotation += deltaRotation;
      currentRotation %= Math.PI * 2;
      currentSpeedValue = acceleratedSpeed;
      if (drawCallback) drawCallback(currentRotation);
      animationId = raf(animate);
    };

    animationId = raf(animate);
  };

  const stopSpin = async (
    targetRouletteItemId: string,
    currentRouletteItems: InternalRouletteItem[],
    sectorAngle: number,
    duration: number = 3,
    occurrence?: number,
    pattern: StopPattern = "normal"
  ): Promise<string | null> => {
    if (disposed) return null;
    if (duration <= 0) {
      throw new Error("Duration must be positive");
    }

    if (occurrence !== undefined && occurrence <= 0) {
      throw new Error("occurrence must be >= 1");
    }

    const candidates = currentRouletteItems.filter((item) => {
      const idsToCheck = [String(item.id), String((item as any).prizeId ?? "")];
      const targetStr = String(targetRouletteItemId);
      const match = idsToCheck.some((x) => x === targetStr);
      if (!match) {
        // check for simple suffix / duplication forms (e.g., original id match)
        const original = String((item as any).originalPrizeId ?? "");
        if (original && original === targetStr) return true;
      }
      return match;
    });
    if (candidates.length === 0) {
      throw new Error("Target prize not found");
    }
    let chosenSectorIndex: number;
    if (occurrence !== undefined) {
      // 明示指定: 従来どおり、その番目の候補。無ければ最後の候補。
      const finalPrize = candidates.at(occurrence - 1) ?? candidates[candidates.length - 1];
      chosenSectorIndex = finalPrize.index;
    } else {
      // 省略: 盤面上の対象セクターすべて(drawWheel と同じ分割数)からランダムに1つ。
      const totalSectors = Math.max(8, currentRouletteItems.length);
      const sectorCandidates: number[] = [];
      for (const item of candidates) {
        for (let idx = item.index; idx < totalSectors; idx += currentRouletteItems.length) {
          sectorCandidates.push(idx);
        }
      }
      chosenSectorIndex = sectorCandidates[Math.floor((opts?.rng ?? Math.random)() * sectorCandidates.length)];
    }

    const targetAngle = calculateTargetRotation(chosenSectorIndex, sectorAngle);

    // If there's a pending stop from a previous call, resolve it now
    // because this new stop supersedes it.
    if (pendingStopResolve) {
      try {
        pendingStopResolve(pendingStopTargetId);
      } catch {}
      pendingStopResolve = null;
      pendingStopTargetId = null;
    }

    if (animationId) {
      cancelRaf(animationId);
      animationId = null;
    }

    // 止まり方によって減速にかける時間を伸ばす(当選の角度は変わらない)
    const decelSeconds = duration * (STOP_PATTERN_DURATION_FACTOR[pattern] ?? 1);
    const decelStartTime = nowFn();
    const startRotation = currentRotation;
    const initialSpeed = currentSpeedValue;
    const totalRotation = calculateTotalRotation(
      startRotation,
      targetAngle,
      initialSpeed,
      duration
    );

    // Return a Promise that resolves with the target id when this
    // deceleration completes. If another stopSpin is called while
    // this is pending, that new call will immediately resolve this
    // Promise (with its target id) and take over the animation.
    return await new Promise<string | null>((resolve) => {
      // If there's an earlier pending stop, resolve it now so it
      // doesn't hang.
      if (pendingStopResolve) {
        try {
          pendingStopResolve(pendingStopTargetId);
        } catch {}
        pendingStopResolve = null;
        pendingStopTargetId = null;
      }

      // Register this stop's resolver and target id.
      pendingStopResolve = resolve;
      pendingStopTargetId = targetRouletteItemId;

      const animate = () => {
        const elapsed = nowFn() - decelStartTime;
        const rotation =
          pattern === "normal"
            ? calculateDeceleratedRotationCalc(totalRotation, duration, initialSpeed, elapsed, startRotation).rotation
            : calculatePatternRotation(pattern, totalRotation, startRotation, elapsed / (decelSeconds * 1000), sectorAngle);

        currentRotation = rotation;
        currentRotation %= Math.PI * 2;

        if (drawCallback) drawCallback(currentRotation);

        // Continue animation until the requested duration elapses.
        if (elapsed < decelSeconds * 1000) {
          animationId = raf(animate);
        } else {
          if (animationId) cancelRaf(animationId);
          animationId = null;

          // Resolve this stop (if still pending) and clear refs.
          if (pendingStopResolve) {
            const r = pendingStopResolve;
            pendingStopResolve = null;
            pendingStopTargetId = null;
            try {
              r(targetRouletteItemId);
            } catch {}
          }

          spinning.value = false;
        }
      };

      animationId = raf(animate);
    });
  };

  return {
    startSpin,
    stopSpin,
    dispose,
    spinning,
    // テスト用実装開始
    get currentSpeed() {
      return currentSpeedValue;
    },
    getRotation: () => currentRotation,
    get currentRotation() {
      return currentRotation;
    },
    // テスト用実装終了
  };
}
