package store

import (
	"context"
	"example.com/app/ent"
)

func Save(ctx context.Context, client *ent.Client, shop, src string) error {
	_, err := client.ScriptTag.Create().SetShop(shop).SetSrc(src).Save(ctx)
	return err
}
