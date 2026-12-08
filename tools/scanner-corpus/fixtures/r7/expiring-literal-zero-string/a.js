fetch(`https://${shop}/admin/oauth/access_token`, { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, code, expiring: '0' }) });
