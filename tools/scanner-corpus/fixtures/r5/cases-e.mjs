const pkg = '{"name":"app","dependencies":{"express":"^4"}}';
export const cases = [
{ name: 'append-code-destructure', expect: 'HIGH (code exchange without expiring)', files: { 'package.json': pkg,
  'oauth.js': `export async function callback(shop, code) {
  const params = new URLSearchParams();
  params.append('client_id', ID);
  params.append('client_secret', SECRET);
  params.append('code', code);
  const r = await fetch(°https://§{shop}/admin/oauth/access_token°, { method: 'POST', body: params });
  const { access_token, refresh_token, expires_in } = await r.json();
  await db.save({ shop, access_token, refresh_token, expires_in });
}
` } },
{ name: 'form-set-go', expect: 'HIGH (go form.Set code, no expiring)', files: { 'go.mod': 'module x',
  'oauth.go': `package main
func exchange(shop, code string) (*Tok, error) {
	form := url.Values{}
	form.Set("client_id", id)
	form.Set("client_secret", secret)
	form.Set("code", code)
	resp, err := http.PostForm("https://"+shop+"/admin/oauth/access_token", form)
	if err != nil { return nil, err }
	var t Tok
	json.NewDecoder(resp.Body).Decode(&t)
	return &Tok{Access: t.AccessToken, Refresh: t.RefreshToken}, nil
}
type Tok struct { AccessToken string °json:"access_token"°; RefreshToken string °json:"refresh_token,omitempty"° }
` } },
{ name: 'py-data-code-assign', expect: 'HIGH', files: { 'requirements.txt': 'x',
  'app/oauth.py': `import requests
def callback(shop, code):
    data = {"client_id": KEY, "client_secret": SECRET}
    data["code"] = code
    r = requests.post(f"https://{shop}/admin/oauth/access_token", data=data)
    d = r.json()
    save(shop, access_token=d["access_token"], refresh_token=d.get("refresh_token"))
` } },
];
