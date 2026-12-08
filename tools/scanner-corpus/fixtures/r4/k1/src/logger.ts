// keep token request bodies out of the logs
const TOKEN_PATH = '/admin/oauth/access_token';
export function canLogBody(url: string) { return !url.includes(TOKEN_PATH); }
