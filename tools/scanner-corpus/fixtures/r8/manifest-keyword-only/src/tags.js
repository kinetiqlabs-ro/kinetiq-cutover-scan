import { myClient } from './client.js';
export const add = (shop) => myClient(shop).scriptTag.create({ event: 'onload', src: 'https://cdn.example.com/w.js' });
