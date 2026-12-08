export async function callback(url: string, code: string) {
  const r = await fetch(url, { method: "POST", body: JSON.stringify({ client_id: ID, client_secret: SECRET, code, expiring: false }) });
  return (await r.json()).access_token;
}
