import { Session } from '@shopify/shopify-api';
export function makeStorage(pool) {
  return {
    async loadSession(id) {
      const result = await pool.query('SELECT * FROM shopify_sessions WHERE id = $1', [id]);
      if (!result.rows.length) return undefined;
      const row = result.rows[0];
      return new Session({ id: row.id, shop: row.shop, state: row.state, isOnline: false, accessToken: row.access_token });
    },
  };
}
