import { AppConfig } from './config.js';
import { supabase } from './supabase.js';
import { shareFileId, bytesToBase64 } from './share-file.js';

/**
 * Network side of the author panel: the three /panel routes of the Worker (see
 * workers/api/src/panel.js). Every request carries the Supabase access token.
 */

/** Failure of a panel request. `code` is the Worker's `error` value (or 'network' / 'unauthorized'). */
export class PanelError extends Error {
    constructor(code, { status = 0, detail = null } = {}) {
        super(code);
        this.name = 'PanelError';
        this.status = status;
        this.code = code;
        this.detail = detail;
    }
}

// Copy of PANEL_SHARE_LINK in the Worker: the only share link shape a submission accepts
const PANEL_SHARE_LINK = /^https:\/\/perchance\.org\/ai-character-chat\?data=[^&#\s]*(?:~|%7E)([0-9a-f]{32})\.gz$/i;

/**
 * The share link to store for a character: `input` when it already is a Perchance share
 * link, or one built from the file id of a direct file link (or of a bare `<id>.gz` name)
 * and the character name. Null when no 32-hex file id can be found.
 */
export function panelShareUrl(input, name) {
    const text = String(input ?? '').trim();
    if (PANEL_SHARE_LINK.test(text)) return text;

    const id = shareFileId(text) ?? /^([0-9a-f]{32})\.gz$/i.exec(text)?.[1].toLowerCase();
    if (!id || !/^[0-9a-f]{32}$/.test(id)) return null;
    return `https://perchance.org/ai-character-chat?data=${encodeURIComponent(String(name ?? '').trim() || 'Character')}~${id}.gz`;
}

async function request(path, options = {}) {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) throw new PanelError('unauthorized', { status: 401 });

    let response;
    try {
        response = await fetch(`${AppConfig.apiBaseUrl}${path}`, {
            ...options,
            headers: { ...options.headers, Authorization: `Bearer ${session.access_token}` }
        });
    } catch {
        throw new PanelError('network');
    }

    if (!response.ok) {
        const body = await response.json().catch(() => null);
        // The 401 bodies are plain sentences ("Login required", "Invalid session")
        const code = response.status === 401 ? 'unauthorized' : (body?.error || `http-${response.status}`);
        throw new PanelError(code, { status: response.status, detail: body?.detail ?? null });
    }
    return response;
}

/** Bytes of the share file behind a share link (the Worker downloads it). */
export async function fetchShareFile(link) {
    const response = await request(`/panel/share-file?url=${encodeURIComponent(link)}`);
    return response.arrayBuffer();
}

// Base64 text as is, bytes converted
const toBase64 = value => (typeof value === 'string' ? value : bytesToBase64(value));

/**
 * Queue a create / update / delete.
 * @param {Object} submission
 * @param {Object} submission.meta - { action, characterId?, shareUrl, form: { description, rating, tags, aiSuggested }, imageNsfw }
 * @param {string|ArrayBuffer|Uint8Array} [submission.shareGz] - New share file (base64 text or bytes)
 * @param {string|ArrayBuffer|Uint8Array} [submission.avatarWebp] - New avatar (base64 text or bytes)
 * @returns {Promise<{ submissionId: string }>}
 */
export async function submitCharacter({ meta, shareGz, avatarWebp }) {
    const body = new FormData();
    body.append('meta', JSON.stringify(meta));
    if (shareGz) body.append('shareGz', toBase64(shareGz));
    if (avatarWebp) body.append('avatarWebp', toBase64(avatarWebp));

    const response = await request('/panel/submit', { method: 'POST', body });
    return response.json();
}

/**
 * Description and tags proposed by the Worker's AI, limited to the known categories.
 * @param {{ name: string, excerpt: string }} input - excerpt up to 4000 characters
 * @returns {Promise<{ description: string, tags: Object<string, string[]> }>}
 */
export async function suggestTags({ name, excerpt }) {
    const response = await request('/panel/suggest-tags', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, excerpt: String(excerpt ?? '').slice(0, 4000) })
    });
    return response.json();
}

/* ------------------------------ Error messages ----------------------------- */

const MESSAGES = {
    'daily-limit': "You reached today's limit of 10 changes.",
    'duplicate': 'This character is already in the catalog.',
    'busy': 'This character is still being published. Try again in a minute.',
    'not-owner': 'You can only change your own characters.',
    'not-a-character': 'This file is not a Perchance character.',
    'export-file': "This is a Perchance export, not a share file. Paste the character's share link instead (in Perchance: Share, then copy the link).",

    'invalid-share-file': 'This file could not be read. Make sure it is a Perchance share file.',
    'invalid-link': 'That is not a valid Perchance share link.',
    'too-large': 'The share file is too big (2 MB at most).',
    'share-file-unavailable': 'Could not download the share file. Check the link and try again.',
    'share-link-mismatch': 'The share link does not match this file. Paste the link you got when sharing this character.',
    'not-found': 'This character no longer exists.',
    'inbox-unavailable': 'Publishing is unavailable right now. Try again in a few minutes.',
    'queue-unavailable': 'Publishing is unavailable right now. Try again in a few minutes.',
    'ai-unavailable': 'Suggestions are unavailable right now.',
    'unauthorized': 'Your session expired. Log in again.',
    'network': 'Could not reach the server. Check your connection and try again.',

    'avatar-fetch-failed': "Could not load the character's image. Upload one instead.",
    'webp-unsupported': 'This browser cannot convert images to WebP. Try another browser.',
    'avatar-too-large': 'This image is too big once converted (300 KB at most).',
    'avatar-unreadable': 'This image could not be read.'
};

// Reasons a submission can fail after it was queued (character_submissions.error)
const SUBMISSION_ERRORS = {
    'invalid-request': 'The request was not valid.',
    'invalid-share-file': 'The share file could not be read.',
    'too-many-images': 'The character has too many embedded images (20 at most).',
    'image-upload-failed': 'The embedded images could not be uploaded.',
    'data-image-left': 'An embedded image could not be converted.',
    'missing-avatar': 'The character has no image.',
    'not-found': 'The character no longer exists.',
    'build-failed': 'The character could not be built.',
    'not-panel-character': 'This character was not published through the panel, so it cannot be edited here.',
    'duplicate-content': 'This character is already in the catalog: its role instruction is the same as another one.',
    'similar-content': "This character is almost the same as another author's character in the catalog.",
    'inbox-unavailable': 'Publishing was unavailable. Try again.',
    'share-link-mismatch': 'The share link does not match this file. Paste the link you got when sharing this character.',
    'share-file-unavailable': 'The share file could not be downloaded from Perchance to check the link. Try again.',
    'sync rejected the folder (see the Action summary)': 'The catalog rejected this character.'
};

/** Short English copy for a PanelError (or any error thrown while preparing a submission). */
export function describeError(error) {
    const code = error?.code ?? error?.message;
    if (code === 'invalid' && error?.detail === 'share-link') {
        return 'Use the share link Perchance gives you: https://perchance.org/ai-character-chat?data=...';
    }
    if (code === 'invalid' && error?.detail) return `The request was rejected: ${error.detail}.`;
    return MESSAGES[code] || 'Something went wrong. Please try again.';
}

/** Copy for the `error` of a failed character_submissions row. */
export function describeSubmissionError(code) {
    return SUBMISSION_ERRORS[code] || (code ? String(code) : 'Unknown error');
}
