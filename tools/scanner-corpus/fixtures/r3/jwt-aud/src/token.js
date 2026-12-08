
import { clientAssertion } from './assertion.js';
export async function appToken(shop) {
  const r = await fetch(tokenUrl(shop), { method: 'POST', body: new URLSearchParams({ grant_type: 'client_credentials', client_id: ID, client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: clientAssertion(shop, ID, KEY) }) });
  return r.json();
}