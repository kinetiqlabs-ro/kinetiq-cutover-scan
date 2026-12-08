
import { TOKEN_PATH } from './constants';
export async function callback(shop: string, code: string) {
  const res = await fetch('https://' + shop + TOKEN_PATH, { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, code }) });
  return res.json();
}