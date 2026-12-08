export async function exchange(shop, t) {
  return fetch(`https://${shop}/admin/oauth/access_token`, {
    method: "POST",
    body: JSON.stringify({
      grant_type:
        "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token: t,
    }),
  });
}
