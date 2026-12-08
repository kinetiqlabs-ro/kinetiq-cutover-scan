import { google } from 'googleapis';
export async function refreshAccessToken(client) { return client.refreshAccessToken(); }
