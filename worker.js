// Cloudflare Workers: o mesmo app Express do Mac (src/app.js), só o painel.
// Arquivos de public/ saem direto pela CDN (assets); /api/* passa por aqui.
import { httpServerHandler } from 'cloudflare:node';
import app from './src/app.js';

app.listen(3000);
export default httpServerHandler({ port: 3000 });
