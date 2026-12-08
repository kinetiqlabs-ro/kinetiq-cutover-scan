
import jwt from 'jsonwebtoken';
export function clientAssertion(shop, clientId, key) {
  return jwt.sign({ iss: clientId, sub: clientId, aud: `https://${shop}/admin/oauth/access_token`, jti: crypto.randomUUID() }, key, { algorithm: 'RS256', expiresIn: 60 });
}