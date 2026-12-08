package main

import (
	"context"

	goshopify "github.com/bold-commerce/go-shopify/v4"
)

func install(ctx context.Context, client *goshopify.Client) error {
	tag := goshopify.ScriptTag{Event: "onload", Src: "https://x.example/a.js"}
	_, err := client.ScriptTag.
		Create(ctx, tag)
	return err
}
