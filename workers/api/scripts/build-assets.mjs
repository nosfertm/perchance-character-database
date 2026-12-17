/**
 * Copies the SFW character images into public/img/, the Worker's static assets.
 *
 * A request that matches a static asset is served by Cloudflare without running
 * the Worker, and does not count towards the daily request limit. NSFW images
 * stay out: they need the content token, so they keep going through the Worker,
 * as does any image added after the last deploy (no asset yet -> the Worker
 * proxies it from GitHub).
 *
 * Usage (from workers/api): node scripts/build-assets.mjs [repo root]
 */

import { cpSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const workerDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(process.argv[2] || join(workerDir, '..', '..'));
const sourceDir = join(repoRoot, 'ai-character-chat', 'characters', 'sfw');
const publicDir = join(workerDir, 'public');

const IMAGE = /\.(webp|png|jpe?g|gif)$/i;
const MAX_ASSET_SIZE = 25 * 1024 * 1024; // Cloudflare's limit per static asset
const BROWSER_TTL = 60 * 60 * 24 * 7;    // same as SFW_BROWSER_TTL in src/index.js

rmSync(publicDir, { recursive: true, force: true });

let copied = 0;
for (const folder of readdirSync(sourceDir, { withFileTypes: true })) {
    if (!folder.isDirectory()) continue;
    for (const file of readdirSync(join(sourceDir, folder.name))) {
        const source = join(sourceDir, folder.name, file);
        if (!IMAGE.test(file) || statSync(source).size > MAX_ASSET_SIZE) continue;
        const target = join(publicDir, 'img', relative(repoRoot, source));
        mkdirSync(dirname(target), { recursive: true });
        cpSync(source, target);
        copied++;
    }
}

// The site adds ?v=<asset_version> to each image URL, so a long browser cache is safe
writeFileSync(join(publicDir, '_headers'), `/img/*
  Cache-Control: public, max-age=${BROWSER_TTL}
  Access-Control-Allow-Origin: *
  X-Content-Type-Options: nosniff
`);

console.log(`${copied} images copied to ${relative(process.cwd(), publicDir) || '.'}`);
