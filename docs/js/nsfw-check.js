import { isNsfw } from './share-file.js';

/**
 * Browser-side NSFW check of an avatar with nsfwjs, the same model and thresholds the
 * scraper uses (isNsfw in share-file.js). nsfwjs (its browser build already contains
 * tfjs) and the MobileNetV2 model (about 3.6 MB) are loaded from the CDN on first use only.
 * The model files must come before nsfwjs.min.js: it finds them as script globals.
 */

const BASE = 'https://cdn.jsdelivr.net/npm/nsfwjs@4.3.0/dist';
const SCRIPTS = [
    `${BASE}/models/mobilenet_v2/model.min.js`,
    `${BASE}/models/mobilenet_v2/group1-shard1of1.min.js`,
    `${BASE}/browser/nsfwjs.min.js`
];

function loadScript(src) {
    return new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = src;
        script.onload = resolve;
        script.onerror = () => reject(new Error(`Could not load ${src}`));
        document.head.appendChild(script);
    });
}

let modelPromise = null;

function loadModel() {
    modelPromise ??= (async () => {
        await Promise.all(SCRIPTS.slice(0, 2).map(loadScript));
        await loadScript(SCRIPTS[2]);
        return window.nsfwjs.load();
    })().catch(error => {
        modelPromise = null;
        throw error;
    });
    return modelPromise;
}

/**
 * Whether the image is NSFW. Rejects when the model cannot be loaded or run: the caller
 * treats that as "could not verify".
 * @param {Blob} blob
 * @returns {Promise<{ nsfw: boolean, predictions: Array<{ className: string, probability: number }> }>}
 */
export async function classifyAvatar(blob) {
    const model = await loadModel();
    const url = URL.createObjectURL(blob);
    try {
        const image = new Image();
        image.src = url;
        await image.decode();
        const predictions = await model.classify(image, 5);
        return { nsfw: isNsfw(predictions), predictions };
    } finally {
        URL.revokeObjectURL(url);
    }
}
