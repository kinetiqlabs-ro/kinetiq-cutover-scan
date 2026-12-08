package main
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
type Tok struct { AccessToken string `json:"access_token"`; RefreshToken string `json:"refresh_token,omitempty"` }
