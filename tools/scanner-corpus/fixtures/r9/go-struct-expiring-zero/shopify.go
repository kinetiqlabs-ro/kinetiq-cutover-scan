package app

type Payload struct {
	ClientID     string `json:"client_id"`
	ClientSecret string `json:"client_secret"`
	Code         string `json:"code"`
	Expiring     int    `json:"expiring"`
}

func exchange(shop, code string) Payload {
	body := Payload{
		ClientID:     id,
		ClientSecret: secret,
		Code:         code,
		Expiring:     0,
	}
	post("https://"+shop+"/admin/oauth/access_token", body)
	return body
}
