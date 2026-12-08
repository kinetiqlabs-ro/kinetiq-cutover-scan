package main

import (
	"net/http"

	goshopify "github.com/bold-commerce/go-shopify/v5"
)

var app = goshopify.App{ApiKey: "k", ApiSecret: "s", RedirectUrl: "https://x/cb", Scope: "read_products"}

func callback(w http.ResponseWriter, r *http.Request) {
	shop := r.URL.Query().Get("shop")
	tok, err := app.GetExpiringAccessToken(r.Context(), shop, r.URL.Query().Get("code"))
	if err != nil {
		return
	}
	saveToken(shop, tok.AccessToken)
}
