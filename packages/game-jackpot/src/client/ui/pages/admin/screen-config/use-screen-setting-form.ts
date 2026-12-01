/**
 * 画面設定のフォーム1つ分の状態と操作(読み込み・保存・失敗の表示・最新の読み込み・未保存の確認)。画面設定の各フォームが共用する。
 * 保存は、サーバーの最新の値に、触った項目だけを当てる(`useFormDraft`)。他の人が同じ項目を変えていたら止める。
 */
import { onBeforeUnmount, onMounted, ref } from "vue";
import { onBeforeRouteLeave } from "vue-router";
import { container } from "tsyringe";
import { eventBus } from "@octopus/client-common/events/event-bus";
import { useSave } from "@octopus/composables/use-save";
import { uploadProgressText } from "@octopus/sync-engine/commit-record";
import { toast, useConfirm } from "@octopus/ui-kit";
import { JackpotRepository } from "@model/jackpot-repository";
import { JACKPOT_RECORD_KIND } from "@model/jackpot-record-kinds";
import { ScreenSettingsService } from "@control/screen-config/screen-settings-service";
import { useFormDraft } from "@ui/composables/use-form-draft";
import { useMediaDraft } from "@ui/composables/use-media-draft";

export interface ScreenSettingFormOptions<T extends object> {
  screenName: string;
  settingName: string;
  empty: T;
  /** 保存してある値(無ければ null)を、フォームの値にする。 */
  decode(stored: any): T;
  /** フォームの値を、保存する値にする。 */
  encode(form: T): unknown;
  /** 入力の値を保存する形にそろえる(項目ごとに独立していること)。 */
  normalize?(form: T): T;
  /** フォームが参照している素材の名前。 */
  mediaNames(form: T): (string | null | undefined)[];
}

/** 画面設定のフォーム1つ分を作る。 */
export function useScreenSettingForm<T extends object>(options: ScreenSettingFormOptions<T>) {
  const { screenName, settingName, decode, encode, mediaNames } = options;
  const service = container.resolve(ScreenSettingsService);
  const media = useMediaDraft();
  const form = useFormDraft<T>(options.empty, async () => decode(await service.fetchScreenSetting(screenName, settingName)), options.normalize);
  const { saving, failure, progress, run, clear } = useSave();
  const { confirm } = useConfirm();
  const saveStatus = ref("");

  media.track(() => mediaNames(form.view.value as T));

  async function save(): Promise<void> {
    saveStatus.value = "";
    const ok = await run(async () => {
      const files = media.filesFor(mediaNames(form.view.value as T));
      await form.save((apply) =>
        service.saveScreenSetting(screenName, settingName, (stored) => encode(apply(decode(stored))), files, (p) => {
          progress.value = uploadProgressText(p);
        })
      );
      // 送ったファイルは、次の保存で送り直さない(後から他の人が差し替えた同じ名前の素材を、戻さないように)
      media.forget(files);
    });
    if (!ok) return;
    saveStatus.value = "保存しました";
    await media.reload();
  }

  function discard(): void {
    form.discard();
    media.discard();
    clear();
  }

  /** 他の人が更新していたとき: 入力を捨てて、最新の内容を読み込む。 */
  async function reloadLatest(): Promise<void> {
    if (!(await confirm({ message: "入力は破棄されます。続けますか?", confirmLabel: "破棄して読み込む", danger: true }))) return;
    try {
      await container.resolve(JackpotRepository).pull();
    } catch (error) {
      console.error("最新の取得エラー:", error);
      toast.error("最新を取得できませんでした");
      return;
    }
    discard();
    await Promise.all([form.load(), media.reload()]);
  }

  // 控えが変わったら読み直す。読み込みは「読み込んだ値」だけを更新し、入力の途中の項目とその前提には触れない
  const onRecordsChanged = ({ kind }: { kind: string }) => {
    if (kind === JACKPOT_RECORD_KIND) void Promise.all([form.load(), media.reload()]);
  };

  const showUnsavedDialog = ref(false);
  let leave: (() => void) | null = null;
  onBeforeRouteLeave((_to, _from, next) => {
    if (form.dirty.value) {
      showUnsavedDialog.value = true;
      leave = next;
    } else {
      next();
    }
  });
  const discardAndLeave = () => {
    showUnsavedDialog.value = false;
    discard();
    leave?.();
  };
  const cancelLeave = () => {
    showUnsavedDialog.value = false;
    leave = null;
  };

  onMounted(async () => {
    eventBus.on("records:changed", onRecordsChanged);
    await Promise.all([form.load(), media.reload()]);
  });
  onBeforeUnmount(() => eventBus.off("records:changed", onRecordsChanged));

  return { form, media, saving, failure, progress, saveStatus, save, reloadLatest, showUnsavedDialog, discardAndLeave, cancelLeave };
}
