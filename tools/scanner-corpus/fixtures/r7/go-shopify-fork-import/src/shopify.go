package app

import "gopkg.in/dommmel/go-shopify.v2"

func callback(c context.Context, shop string, params map[string][]string) {
	token, _ := app.AccessToken(c, shop, params["code"][0])
	_ = token
}
