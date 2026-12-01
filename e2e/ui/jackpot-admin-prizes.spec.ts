import { expect, newDevice, test } from "./fixtures";

/** ジャックポット管理 > 景品: 追加・編集のフォーム(画像4つ・BGM2つの素材欄。どれも同じ素材選択部品)が、保存して再読み込みしても戻る。 */

/** 1x1 の PNG。 */
const PNG_1X1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64");

test.describe("ジャックポット管理の景品", () => {
  test("画像を選んで景品を追加でき、再読み込みしても残る。編集画面では、その画像が登録済みの素材として選ばれている", async ({ browser }) => {
    const d = await newDevice(browser, { signedIn: true });
    const { page } = d;
    // 景品が最初から入っている環境(dev:stack の架空データ)でも通るよう、名前を一意にして、その行だけを見る
    const name = `e2e賞-${Date.now()}`;
    await page.goto("/#/jackpot-admin");
    await page.getByRole("tab", { name: "景品" }).click();
    const row = () => page.getByRole("row").filter({ hasText: name });

    await page.getByRole("button", { name: "追加", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByPlaceholder("景品名").fill(name);
    // 画像の欄もBGMの欄も同じ素材選択部品(画像4つ + BGM2つ)。抽選画像と確変_当選画像にファイルを選ぶ
    const fileInputs = dialog.locator('input[type="file"]');
    await expect(fileInputs).toHaveCount(6);
    // 確変_当選画像は「確変対応あり」をONにしたときだけ選べる(OFFの間は無効)
    await expect(fileInputs.nth(3)).toBeDisabled();
    await dialog.getByTestId("kakuhen-checkbox").check();
    await expect(fileInputs.nth(3)).toBeEnabled();
    await fileInputs.nth(0).setInputFiles({ name: "main.png", mimeType: "image/png", buffer: PNG_1X1 });
    await fileInputs.nth(3).setInputFiles({ name: "win2.png", mimeType: "image/png", buffer: PNG_1X1 });
    await expect(dialog.getByTestId("media-name").nth(0)).toHaveText("main.png");
    await expect(dialog.getByTestId("media-name").nth(3)).toHaveText("win2.png");
    await expect(dialog.locator("img.media-picker__image")).toHaveCount(2);
    // 選んだばかりのファイルは、ほかの画像欄の「登録済みの素材から選ぶ」にも出る(同じ名前 = 同じ素材)
    await expect(dialog.getByTestId("media-select").nth(1).locator("option", { hasText: "main.png" })).toHaveCount(1);
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(dialog).toBeHidden();
    // 画像のある景品は、一覧に画像(選んだ2枚)が出て、無い欄は「なし」の表示になる
    await expect(row().locator("img.preview-img")).toHaveCount(2);
    await expect(row().getByText("確変_抽選画像なし")).toBeVisible();

    await page.reload();
    await page.getByRole("tab", { name: "景品" }).click();
    await expect(row().locator("img.preview-img")).toHaveCount(2);
    await row().getByRole("button", { name: "詳細" }).click();
    const edit = page.getByRole("dialog");
    await expect(edit.getByPlaceholder("景品名")).toHaveValue(name);
    // 保存済みの画像は登録済みの素材として選ばれ、プレビューが出る。選んでいない欄は「未設定」
    await expect(edit.getByTestId("media-name").nth(0)).toHaveText("main.png");
    await expect(edit.getByTestId("media-name").nth(3)).toHaveText("win2.png");
    await expect(edit.getByTestId("kakuhen-checkbox")).toBeChecked();
    await expect(edit.getByTestId("media-name").filter({ hasText: "未設定" })).toHaveCount(4);
    await expect(edit.locator("img.media-picker__image")).toHaveCount(2);
    // 外すと未設定に戻る
    await edit.getByTestId("media-remove").nth(0).click();
    await expect(edit.getByTestId("media-name").nth(0)).toHaveText("未設定");
    await d.context.close();
  });

  test("景品を1件ずつ編集して保存しても、他の景品は消えない(再読み込み後も、別の端末でも)", async ({ browser }) => {
    const d = await newDevice(browser, { signedIn: true });
    const { page } = d;
    const stamp = Date.now();
    const names = [`e2e賞A-${stamp}`, `e2e賞B-${stamp}`];
    const edited = [`e2e改A-${stamp}`, `e2e改B-${stamp}`];
    await page.goto("/#/jackpot-admin");
    // 追加はサーバーの最新に当てるので、一覧を受け取る前に操作しても、ほかの景品は消えない
    await page.getByRole("tab", { name: "景品" }).click();
    const row = (name: string) => page.getByRole("row").filter({ hasText: name });

    for (const name of names) {
      await page.getByRole("button", { name: "追加", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByPlaceholder("景品名").fill(name);
      await dialog.getByRole("button", { name: "保存" }).click();
      await expect(dialog).toBeHidden();
      await expect(row(name)).toHaveCount(1);
    }

    // 1件ずつ編集して保存する
    for (const [i, name] of names.entries()) {
      await row(name).getByRole("button", { name: "詳細" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByPlaceholder("景品名").fill(edited[i]);
      await dialog.getByRole("button", { name: "保存" }).click();
      await expect(dialog).toBeHidden();
    }
    for (const name of edited) await expect(row(name)).toHaveCount(1);
    for (const name of names) await expect(row(name)).toHaveCount(0);

    await page.reload();
    await page.getByRole("tab", { name: "景品" }).click();
    for (const name of edited) await expect(row(name)).toHaveCount(1);

    // 別の端末(空の端末)にも、取り込んだあと両方の景品が出る
    const other = await newDevice(browser, { signedIn: true });
    await other.page.goto("/#/jackpot-admin");
    await other.page.getByRole("tab", { name: "景品" }).click();
    for (const name of edited) await expect(other.page.getByRole("row").filter({ hasText: name })).toHaveCount(1);
    await other.context.close();
    await d.context.close();
  });
});
