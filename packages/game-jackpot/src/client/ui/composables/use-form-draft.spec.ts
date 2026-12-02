import { describe, it, expect } from 'vitest';
import { useFormDraft } from './use-form-draft';

type Cfg = { sec: number; mode: string; bgms: string[] };
const EMPTY: Cfg = { sec: 4, mode: 'auto', bgms: [] };

/** 読み込みの完了を手で操作できる取得関数。 */
function controlledFetch() {
  const pending: Array<(v: Cfg) => void> = [];
  const fail: Array<(e: unknown) => void> = [];
  const fetch = () => new Promise<Cfg>((resolve, reject) => { pending.push(resolve); fail.push(reject); });
  return { fetch, resolve: (v: Cfg, i = 0) => pending[i](v), reject: (e: unknown, i = 0) => fail[i](e), calls: () => pending.length };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('useFormDraft', () => {
  it('読み込み前に入力した値は、読み込みが終わっても消えない(不具合の再現)', async () => {
    const c = controlledFetch();
    const form = useFormDraft(EMPTY, c.fetch);
    const loading = form.load();
    form.set('sec', 9);
    expect(form.view.value.sec).toBe(9);
    c.resolve({ sec: 4, mode: 'fixed', bgms: ['a'] });
    await loading;
    expect(form.view.value.sec).toBe(9); // 触った項目は入力のまま
    expect(form.view.value.mode).toBe('fixed'); // 触っていない項目は読み込んだ値
    expect(form.dirty.value).toBe(true);
  });

  it('同期でサーバーの値が変わっても、触った項目は残り、触っていない項目は新しい値になる', async () => {
    let server: Cfg = { sec: 4, mode: 'auto', bgms: [] };
    const form = useFormDraft(EMPTY, async () => ({ ...server }));
    await form.load();
    form.set('sec', 9);
    server = { sec: 6, mode: 'fixed', bgms: ['x'] };
    await form.load();
    expect(form.view.value).toEqual({ sec: 9, mode: 'fixed', bgms: ['x'] });
  });

  it('触っていなければ dirty ではなく、読み込み・同期の値がそのまま見える', async () => {
    let server: Cfg = { sec: 4, mode: 'auto', bgms: [] };
    const form = useFormDraft(EMPTY, async () => ({ ...server }));
    expect(form.dirty.value).toBe(false);
    await form.load();
    server = { sec: 7, mode: 'auto', bgms: [] };
    await form.load();
    expect(form.view.value.sec).toBe(7);
    expect(form.dirty.value).toBe(false);
  });

  it('0・空文字・false に変えた項目も、入力として残る', async () => {
    const form = useFormDraft<{ n: number; s: string; b: boolean }>({ n: 1, s: 'a', b: true }, async () => ({ n: 1, s: 'a', b: true }));
    await form.load();
    form.set('n', 0); form.set('s', ''); form.set('b', false);
    expect(form.view.value).toEqual({ n: 0, s: '', b: false });
  });

  it('保存は読み込みの完了を待ち、base に draft を重ねたものを送る', async () => {
    const c = controlledFetch();
    const form = useFormDraft(EMPTY, c.fetch);
    const loading = form.load();
    form.set('sec', 9);
    const sent: Cfg[] = [];
    const saving = form.save(async (apply) => { sent.push(apply({ sec: 4, mode: 'fixed', bgms: ['a'] })); });
    await tick();
    expect(sent).toEqual([]); // まだ読み込み中なので送らない
    c.resolve({ sec: 4, mode: 'fixed', bgms: ['a'] });
    await loading;
    // 保存後の読み直し用
    await tick();
    c.resolve({ sec: 9, mode: 'fixed', bgms: ['a'] }, 1);
    await saving;
    expect(sent).toEqual([{ sec: 9, mode: 'fixed', bgms: ['a'] }]); // 4 に戻らず、読み込んだ mode も欠けない
  });

  it('保存に成功したら draft を空にし、読み直した値が見える', async () => {
    let server: Cfg = { sec: 4, mode: 'auto', bgms: [] };
    const form = useFormDraft(EMPTY, async () => ({ ...server }));
    await form.load();
    form.set('sec', 9);
    await form.save(async (apply) => { server = apply(server); });
    expect(form.dirty.value).toBe(false);
    expect(form.view.value.sec).toBe(9);
  });

  it('保存に失敗したら draft は残る', async () => {
    const form = useFormDraft(EMPTY, async () => ({ ...EMPTY }));
    await form.load();
    form.set('sec', 9);
    await expect(form.save(async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(form.dirty.value).toBe(true);
    expect(form.view.value.sec).toBe(9);
  });

  it('保存中に入力した項目は draft に残り、保存した項目だけが消える', async () => {
    let server: Cfg = { sec: 4, mode: 'auto', bgms: [] };
    const form = useFormDraft(EMPTY, async () => ({ ...server }));
    await form.load();
    form.set('sec', 9);
    await form.save(async (apply) => {
      server = apply(server);
      form.set('mode', 'fixed'); // 保存の最中の入力
      form.set('sec', 11); // 保存した項目を、さらに書き換えた
    });
    expect(form.view.value.mode).toBe('fixed');
    expect(form.view.value.sec).toBe(11);
    expect(form.dirty.value).toBe(true);
  });

  it('配列は edit で写しを編集し、読み込んだ値(base)を書き換えない', async () => {
    const server: Cfg = { sec: 4, mode: 'auto', bgms: ['a'] };
    const form = useFormDraft(EMPTY, async () => ({ ...server, bgms: [...server.bgms] }));
    await form.load();
    form.edit('bgms', (b) => { b.push('b'); });
    form.edit('bgms', (b) => { b.splice(0, 1); });
    expect(form.view.value.bgms).toEqual(['b']);
    await form.load();
    expect(form.view.value.bgms).toEqual(['b']);
    form.discard();
    expect(form.view.value.bgms).toEqual(['a']);
  });

  it('discard で入力を捨てると、サーバーの値に戻り dirty でなくなる', async () => {
    const form = useFormDraft(EMPTY, async () => ({ ...EMPTY }));
    await form.load();
    form.set('sec', 9);
    form.discard();
    expect(form.dirty.value).toBe(false);
    expect(form.view.value.sec).toBe(4);
  });

  it('読み込みに失敗したままでは保存しない(既定値で上書きしない)', async () => {
    const c = controlledFetch();
    const form = useFormDraft(EMPTY, c.fetch);
    const loading = form.load();
    c.reject(new Error('offline'));
    await loading;
    expect(form.status.value).toBe('failed');
    let sent = false;
    await expect(form.save(async () => { sent = true; })).rejects.toThrow();
    expect(sent).toBe(false);
  });

  it('遅れて返った古い読み込みは捨てる', async () => {
    const c = controlledFetch();
    const form = useFormDraft(EMPTY, c.fetch);
    const first = form.load();
    const second = form.load();
    c.resolve({ sec: 8, mode: 'auto', bgms: [] }, 1);
    await second;
    c.resolve({ sec: 5, mode: 'auto', bgms: [] }, 0);
    await first;
    expect(form.view.value.sec).toBe(8);
  });

  describe('保存は最新に当てる(seen は最初に触れた時の値)', () => {
    const setup = async (normalize?: (v: Cfg) => Cfg) => {
      const state = { server: { sec: 4, mode: 'auto', bgms: ['a'] } as Cfg };
      const form = useFormDraft(EMPTY, async () => JSON.parse(JSON.stringify(state.server)) as Cfg, normalize);
      await form.load();
      const save = () => form.save(async (apply) => { state.server = apply(state.server); });
      return { state, form, save };
    };

    it('開いたあとに他の人が同じ項目を変えて、取り込んだあとでも、保存は止まる(上書きしない)', async () => {
      const { state, form, save } = await setup();
      form.set('sec', 9);
      state.server = { ...state.server, sec: 7 };
      await form.load();
      await expect(save()).rejects.toMatchObject({ name: 'StaleEditError' });
      expect(state.server.sec).toBe(7);
      expect(form.view.value.sec).toBe(9); // 入力は残る
    });

    it('取り込む前でも、保存の時点の最新が違えば止まる', async () => {
      const { state, form, save } = await setup();
      form.set('sec', 9);
      state.server = { ...state.server, sec: 7 };
      await expect(save()).rejects.toMatchObject({ name: 'StaleEditError' });
      expect(state.server.sec).toBe(7);
    });

    it('他の人が変えたのが別の項目なら、両方残る', async () => {
      const { state, form, save } = await setup();
      form.set('sec', 9);
      state.server = { ...state.server, mode: 'fixed', bgms: ['x'] };
      await save();
      expect(state.server).toEqual({ sec: 9, mode: 'fixed', bgms: ['x'] });
    });

    it('配列は配列全体で1項目', async () => {
      const { state, form, save } = await setup();
      form.edit('bgms', (b) => { b.push('mine'); });
      state.server = { ...state.server, bgms: ['a', 'theirs'] };
      await expect(save()).rejects.toMatchObject({ name: 'StaleEditError' });
      expect(state.server.bgms).toEqual(['a', 'theirs']);
    });

    it('最新がすでに自分の値なら通る(応答が失われたあとの押し直し)', async () => {
      const { state, form, save } = await setup();
      form.set('sec', 9);
      await expect(form.save(async (apply) => { state.server = apply(state.server); throw new Error('timeout'); })).rejects.toThrow('timeout');
      await save();
      expect(state.server.sec).toBe(9);
      expect(form.dirty.value).toBe(false);
    });

    it('値は保存する形にそろえてから比べる', async () => {
      const { state, form, save } = await setup((v) => ({ ...v, sec: Math.min(10, Number(v.sec)) }));
      form.set('sec', 99);
      await expect(form.save(async (apply) => { state.server = apply(state.server); throw new Error('timeout'); })).rejects.toThrow('timeout');
      await save();
      expect(state.server.sec).toBe(10);
    });

    it('読み込み前の入力の前提は、最初に読み込んだ値', async () => {
      const state = { server: { sec: 4, mode: 'auto', bgms: [] } as Cfg };
      const form = useFormDraft(EMPTY, async () => ({ ...state.server }));
      form.set('sec', 9);
      await form.load();
      state.server = { ...state.server, sec: 7 };
      await form.load();
      await expect(form.save(async (apply) => { state.server = apply(state.server); })).rejects.toMatchObject({ name: 'StaleEditError' });
    });

    it('保存中に同じ項目を書き換えても、次の保存は自分の保存を他の人の変更と取り違えない', async () => {
      const { state, form, save } = await setup();
      form.set('sec', 9);
      await form.save(async (apply) => { state.server = apply(state.server); form.set('sec', 11); });
      await save();
      expect(state.server.sec).toBe(11);
    });

    it('ダイアログを開いた時点の値から編集すると、開いている間に取り込んだ他の人の変更で止まる', async () => {
      const { state, form, save } = await setup();
      const opened = form.snapshot('bgms');
      state.server = { ...state.server, bgms: ['theirs'] };
      await form.load();
      form.edit('bgms', (b) => { b.splice(0, 1, 'mine'); }, opened);
      await expect(save()).rejects.toMatchObject({ name: 'StaleEditError' });
      expect(state.server.bgms).toEqual(['theirs']);
    });
  });
});
