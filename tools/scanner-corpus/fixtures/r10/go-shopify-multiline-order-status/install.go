package main

import shopify "github.com/bold-commerce/go-shopify/v4"

func install(ctx context.Context, c *shopify.Client) error {
	_, err := c.ScriptTag.Create(ctx, shopify.ScriptTag{
		Event:        "onload",
		Src:          "https://cdn.example.com/w.js",
		DisplayScope: "order_status",
	})
	return err
}
