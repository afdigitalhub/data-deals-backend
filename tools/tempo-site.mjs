// Makes TEMPO's own website out of the same build: his own front page, name and icon. What he knows stays on the main server.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
const HOME = process.env.TEMPO_HOME || 'https://threed-interactive-shop.onrender.com'; const OUT = 'dist/tempo';
rmSync(OUT, { recursive: true, force: true }); mkdirSync(`${OUT}/icons`, { recursive: true }); mkdirSync(`${OUT}/img`, { recursive: true });
cpSync('dist/web/assets', `${OUT}/assets`, { recursive: true }); for (const f of ['tempo-192.png', 'tempo-512.png']) cpSync(`dist/web/icons/${f}`, `${OUT}/icons/${f}`); cpSync('dist/web/img/tempo.bin', `${OUT}/img/tempo.bin`);
const head = '<title>TEMPO</title><meta name="description" content="TEMPO, a personal robot."><meta name="robots" content="noindex,nofollow"><meta property="og:title" content="TEMPO"><meta property="og:description" content="A personal robot."><meta property="og:image" content="/icons/tempo-512.png">';
let h = readFileSync('dist/web/index.html', 'utf8').replace('<html ', `<html data-app="tempo" data-home="${HOME}" `).replace('<!--HEAD-->', head).replace(/<noscript>[\s\S]*?<\/noscript>/, '').replace('<link rel="icon" href="/icons/favicon.svg" type="image/svg+xml">', '<link rel="icon" href="/icons/tempo-192.png" type="image/png">').replace('/icons/apple-touch-icon.png', '/icons/tempo-192.png');
if (!h.includes('data-app="tempo"') || h.includes('<!--')) throw new Error('front page could not be made'); writeFileSync(`${OUT}/index.html`, h);
const m = JSON.parse(readFileSync('web/public/tempo.webmanifest', 'utf8')); Object.assign(m, { id: '/', start_url: '/', scope: '/', description: 'My robot.' }); writeFileSync(`${OUT}/manifest.webmanifest`, JSON.stringify(m)); writeFileSync(`${OUT}/robots.txt`, 'User-agent: *\nDisallow: /\n');
if (!existsSync(`${OUT}/assets`)) throw new Error('no build'); console.log('tempo site ready');
