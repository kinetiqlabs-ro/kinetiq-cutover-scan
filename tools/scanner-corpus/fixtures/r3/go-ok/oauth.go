package x
func cb(shop, code string) {
  form := url.Values{"client_id": {cid}, "client_secret": {sec}, "code": {code}, "expiring": {"1"}}
  http.PostForm("https://"+shop+"/admin/oauth/access_token", form)
  _ = refreshToken
}