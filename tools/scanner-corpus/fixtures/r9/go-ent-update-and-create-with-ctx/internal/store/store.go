package store

import (
	"context"
	"example.com/app/ent"
)

func Rename(ctx context.Context, client *ent.Client, id int, src string) error {
	return client.ScriptTag.UpdateOneID(id).SetSrc(src).Exec(ctx)
}
