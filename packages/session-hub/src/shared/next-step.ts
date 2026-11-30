export const ADVANCE_COMMAND = "advance";

export const NEXT_STEPS_KEY = "nextSteps";

export interface ScreenStep {
  screenInstanceId: string;
}

export interface AdvancePayload {
  step: unknown;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** 公開状態から、指定したゲームの次の段階を取り出す。 */
export function readPublishedNextStep(data: Record<string, unknown> | null | undefined, game: string): unknown {
  const steps = data?.[NEXT_STEPS_KEY];
  return isObject(steps) ? steps[game] : undefined;
}

/** 「次へ」の指示が指している段階を取り出す。 */
export function readAdvanceStep(payload: unknown): unknown {
  return isObject(payload) ? payload.step : undefined;
}

/** 2つの段階が同じ内容かを比べる。 */
export function isSameStep(a: unknown, b: unknown): boolean {
  if (!isObject(a) || !isObject(b)) return a === b;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => key in b && isSameStep(a[key], b[key]));
}
