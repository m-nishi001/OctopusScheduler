/** 受付QRが開くログインURL(キーはフラグメントに入れる。サーバーには送られない)。 */
export function qrLoginUrl(base, id, key) {
  return key ? `${base}/#/login?id=${encodeURIComponent(id)}&key=${encodeURIComponent(key)}` : "(キーなし)";
}
