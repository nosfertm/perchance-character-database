// Reads Perchance share files (.gz) in the browser. Pure ES module: no DOM access
// at import time, so Node tests can import it. Logic mirrors the scraper repo's
// processor modules (noted per function).

// Mirrors SRC_FIELDS in the scraper's folder.mjs, minus avatar (the panel edits it separately)
export const CONTENT_FIELDS = [
    'name', 'roleInstruction', 'reminderMessage', 'initialMessages', 'scene', 'userCharacter',
    'systemCharacter', 'loreBookUrls', 'imagePromptPrefix', 'imagePromptSuffix',
    'imagePromptTriggers', 'customCode'
];

// Mirrors NSFW_THRESHOLDS and isNsfw in the scraper's nsfw.mjs
export const NSFW_THRESHOLDS = { Porn: 0.7, Sexy: 0.8, Hentai: 0.7 };

export const isNsfw = predictions =>
    predictions.some(p => p.className in NSFW_THRESHOLDS && p.probability >= NSFW_THRESHOLDS[p.className]);

// Mirrors DATA_URL and DEAD_PERCHANCE_HOST in the scraper's images.mjs
const DATA_URL = /^data:(image\/[\w.+-]+);base64,(.*)$/is;
const DEAD_PERCHANCE_HOST = /^https?:\/\/user-uploads\.perchance\.org\/file\//i;

const SHARE_LINK_ID = /(?:~|%7e)([^~?&#/%]+)\.gz/i;
const DIRECT_LINK_ID = /^https?:\/\/(?:user\.uploads\.dev|user-uploads\.perchance\.org)\/file\/([^/?#]+)\.gz(?:[?#].*)?$/i;

/**
 * Lower-case file id from a share link ("...?data=Name~<id>.gz", "%7E" too) or a
 * direct file link, or null. Extends fileIdFromShareUrl in the scraper's dedup.mjs
 * with the direct links.
 */
export function shareFileId(input) {
    const text = String(input ?? '').trim();
    const match = DIRECT_LINK_ID.exec(text) ?? SHARE_LINK_ID.exec(text);
    return match ? match[1].toLowerCase() : null;
}

const MAX_DECOMPRESSED_BYTES = 50 * 1024 * 1024;

/**
 * Gunzip and parse a share file. Throws Error('invalid-share-file') when it cannot be
 * decompressed or parsed, or inflates past `maxBytes` (a gzip bomb); Error('export-file') for
 * a Perchance export (the "dexie" format of Perchance's Export button and of this site's
 * downloads), which is not the file behind a share link; Error('not-a-character') without a
 * roleInstruction.
 */
export async function readShareFile(bytes, { maxBytes = MAX_DECOMPRESSED_BYTES } = {}) {
    let data;
    try {
        const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
        const reader = stream.getReader();
        const decoder = new TextDecoder();
        let size = 0;
        let text = '';
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > maxBytes) {
                await reader.cancel();
                throw new Error('too-big');
            }
            text += decoder.decode(value, { stream: true });
        }
        data = JSON.parse(text + decoder.decode());
    } catch {
        throw new Error('invalid-share-file');
    }
    if (data?.formatName === 'dexie') throw new Error('export-file');
    const character = data?.addCharacter;
    if (!character?.roleInstruction) throw new Error('not-a-character');
    return { data, character };
}

/**
 * Where the avatar comes from: { kind: 'data', dataUrl } | { kind: 'url', url } | { kind: 'none' }.
 * Mirrors avatarSource in the scraper's images.mjs (which returns a buffer for data URLs).
 */
export function avatarSource(character) {
    const url = String(character?.avatar?.url ?? '').trim();
    if (DATA_URL.test(url)) return { kind: 'data', dataUrl: url };
    if (/^https?:\/\//i.test(url)) return { kind: 'url', url: url.replace(DEAD_PERCHANCE_HOST, 'https://user.uploads.dev/file/') };
    return { kind: 'none' };
}

/** Base64 of the bytes, converted in chunks so multi-MB inputs do not overflow the call stack. */
export function bytesToBase64(bytes) {
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const CHUNK = 0x8000;
    let binary = '';
    for (let i = 0; i < view.length; i += CHUNK) {
        binary += String.fromCharCode.apply(null, view.subarray(i, i + CHUNK));
    }
    return btoa(binary);
}

/**
 * Browser only. avatar.webp blob from an image blob or URL: first frame, fit inside
 * 256 px (no enlarging), quality 0.8. Mirrors toAvatarWebp in the scraper's images.mjs.
 */
export async function toAvatarWebp(blobOrUrl) {
    const SIZE = 256;
    let blob = blobOrUrl;
    if (typeof blobOrUrl === 'string') {
        const response = await fetch(blobOrUrl);
        if (!response.ok) throw new Error('avatar-fetch-failed');
        blob = await response.blob();
    }
    const bitmap = await createImageBitmap(blob);
    try {
        const scale = Math.min(1, SIZE / bitmap.width, SIZE / bitmap.height);
        const width = Math.max(1, Math.round(bitmap.width * scale));
        const height = Math.max(1, Math.round(bitmap.height * scale));
        let canvas;
        if (typeof OffscreenCanvas !== 'undefined') {
            canvas = new OffscreenCanvas(width, height);
        } else {
            canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
        }
        const context = canvas.getContext('2d');
        context.imageSmoothingQuality = 'high';
        context.drawImage(bitmap, 0, 0, width, height);
        const out = canvas.convertToBlob
            ? await canvas.convertToBlob({ type: 'image/webp', quality: 0.8 })
            : await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', 0.8));
        // Safari silently returns a PNG when it cannot encode webp
        if (!out || out.type !== 'image/webp') throw new Error('webp-unsupported');
        return out;
    } finally {
        bitmap.close?.();
    }
}
