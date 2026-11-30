import { computed, readonly, ref } from "vue";
import { container } from "tsyringe";
import { AccountsRepository } from "@octopus/accounts";
import type { Member } from "@octopus/accounts";
import { getSessionToken, setSessionToken } from "@octopus/client-common/auth/session-token-store";
import { DeviceResetError, ensureDeviceDataFor, resetDeviceData } from "@octopus/client-common/storage/app-indexeddb-manager";
import { purgeLegacyLocalStorage } from "@octopus/client-common/storage/client-storage-cleanup";
import { announceLogout, onLogoutAnnounced } from "@octopus/client-common/auth/session-tab-sync";
import type { Role } from "../router/auth-guard";
import { UNVERIFIED } from "../router/auth-guard";
import type { SessionCheck } from "../router/auth-guard";

/**
 * ログイン(管理者・参加者)のセッション状態。トークン自体は client-common の store に保持され、
 * APIクライアントが全RPCへ自動付与する。ここでは「今ログインしている人」を管理する。
 */
const currentMember = ref<Member | null>(null);
let restoring: Promise<void> | null = null;
/** ログインの確認が、端末の古いデータを消せずに失敗しているときの説明(接続待ち画面に出す)。 */
const deviceError = ref<string | null>(null);

/**
 * 管理者は端末のデータを同期するので、ログイン中のメンバーにする(= 同期が始まる)より前に、
 * 端末のデータがこのサーバー環境のものかを確かめ、違えば消し終える。
 */
async function prepareDevice(member: Member, instanceId: string): Promise<void> {
  if (member.isAdmin !== true) return;
  try {
    await ensureDeviceDataFor(instanceId);
    deviceError.value = null;
  } catch (e) {
    if (e instanceof DeviceResetError) deviceError.value = e.message;
    throw e;
  }
}

/**
 * 保存済みトークンが有効か一度だけサーバーに確認する(例外で失敗したら次回また試す)。
 * サーバーが null を返したとき(期限切れ・追い出し・ログアウト済み・削除)だけトークンを消す。
 * 例外(通信エラー・タイムアウト・5xx・429)ではトークンを残す。
 */
function restoreSession(): Promise<void> {
  if (!restoring) {
    restoring = (async () => {
      const token = getSessionToken();
      if (!token) return;
      try {
        const session = await container.resolve(AccountsRepository).getSession(token, { retries: 0 });
        const member = session?.member ?? null;
        if (session) await prepareDevice(session.member, session.instanceId);
        currentMember.value = member;
        if (!member) setSessionToken(null);
      } catch (e) {
        restoring = null;
        throw e;
      }
    })();
  }
  return restoring;
}

/** メンバーの役割。管理者フラグが無いメンバーは参加者。 */
export function roleOf(member: Member): Role {
  return member.isAdmin === true ? "admin" : "participant";
}

/** 今ログインしている人の役割。未ログインなら null、通信エラー等で確認できなければ UNVERIFIED(トークンは残る)。 */
export async function ensureRole(): Promise<SessionCheck> {
  try {
    await restoreSession();
  } catch {
    return UNVERIFIED;
  }
  return currentMember.value ? roleOf(currentMember.value) : null;
}

type LoginResponse = Awaited<ReturnType<AccountsRepository["login"]>>;

/** 端末の準備を済ませてから、トークンを保存してログイン状態にする。準備に失敗したら、発行されたセッションは破棄する。 */
async function acceptLogin({ token, member, instanceId }: LoginResponse): Promise<Member> {
  try {
    await prepareDevice(member, instanceId);
  } catch (e) {
    void revoke(token);
    throw e;
  }
  setSessionToken(token);
  currentMember.value = member;
  restoring = Promise.resolve();
  return member;
}

/** 管理者としてログインする。セッショントークンを保存し、ログイン中のメンバーを更新する。 */
export async function signIn(id: string, password: string): Promise<Member> {
  return acceptLogin(await container.resolve(AccountsRepository).login(id, password));
}

/** 受付QRのキーで参加者としてログインする。 */
export async function signInWithKey(id: string, key: string): Promise<Member> {
  return acceptLogin(await container.resolve(AccountsRepository).loginWithKey(id, key));
}

async function revoke(token: string): Promise<void> {
  try {
    await container.resolve(AccountsRepository).logout(token);
  } catch {
    // サーバー側の失効に失敗しても、この端末のトークンは持たない
  }
}

const signOutHandlers: Array<() => void> = [];

/** ログアウトのときに、タブの中で動いているもの(同期・ホストの接続)を止める処理を登録する。 */
export function onBeforeSignOut(handler: () => void): void {
  signOutHandlers.push(handler);
}

/**
 * このタブのログイン状態を捨てる: 動いているものを止めてから、sessionStorage を空にする。
 * IndexedDB は消さない(未アップロードの分は、次にログインしたときに送られる)。
 */
export function clearTabSession(): void {
  for (const handler of signOutHandlers) handler();
  setSessionToken(null);
  try {
    globalThis.sessionStorage?.clear();
  } catch {
    // 使えない環境では、消すものも残っていない
  }
  currentMember.value = null;
  restoring = Promise.resolve();
}

/** ログアウトする。このタブの状態を捨て、同じトークンの別タブに知らせて、サーバーのセッションも破棄する(サーバー側の失敗は無視)。 */
export async function signOut(): Promise<void> {
  const token = getSessionToken();
  clearTabSession();
  if (!token) return;
  announceLogout(token);
  await revoke(token);
}

/** 同じトークンを持つ別タブがログアウトしたら、このタブもログアウトした状態にして `then` を呼ぶ。 */
export function followLogoutFromOtherTabs(then: () => void): void {
  onLogoutAnnounced((token) => {
    if (token !== getSessionToken()) return;
    clearTabSession();
    then();
  });
}

/** この端末に保存したもの(IndexedDB・sessionStorage・旧 localStorage キー)を全部消す。消せなければ例外。 */
export async function clearDeviceCache(): Promise<void> {
  clearTabSession();
  purgeLegacyLocalStorage();
  await resetDeviceData(null);
  deviceError.value = null;
}

/** 画面から使うログイン状態。ログイン中のメンバー(読み取り専用)・ログイン済みか・ログイン/ログアウトの操作。 */
export function useAuthSession() {
  return {
    currentMember: readonly(currentMember),
    isSignedIn: computed(() => currentMember.value !== null),
    deviceError: readonly(deviceError),
    signIn,
    signInWithKey,
    signOut,
  };
}
