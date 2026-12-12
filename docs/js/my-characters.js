import { piniaUser, piniaTheme, piniaSiteConfig } from './store.js';
import { mountPage } from './app-shell.js';
import { supabase } from './supabase.js';
import { ToastUtils } from './utils.js';
import {
    loadCatalog, loadCategories, categoryKey, getNsfwToken, fetchRepoFile, imageUrlFor,
    isNsfwContent, loadProtectedImage, nsfwMode, catalogVersion
} from './catalog.js';
import { readShareFile, shareFileId, CONTENT_FIELDS, avatarSource, bytesToBase64, toAvatarWebp } from './share-file.js';
import { classifyAvatar } from './nsfw-check.js';
import {
    PanelError, fetchShareFile, submitCharacter, suggestTags, panelShareUrl, describeError, describeSubmissionError
} from './panel-api.js';
import CharacterForm from './character-form.js';

const MAX_TAGS = 40;
const MAX_DESCRIPTION = 2000;
const MAX_SHARE_BYTES = 2 * 1024 * 1024;
const MAX_AVATAR_BYTES = 300 * 1024;
const STUCK_MS = 30 * 60 * 1000;
const POLL_MS = 15 * 1000;
const RECENT_PUBLISHED_MS = 60 * 60 * 1000;
const RECENT_FAILED_MS = 7 * 24 * 60 * 60 * 1000;
// A published submission keeps the polling going this long while the catalog does not show it yet
const CATALOG_WAIT_MS = 3 * 60 * 1000;

const sameBytes = (a, b) => {
    const x = new Uint8Array(a);
    const y = new Uint8Array(b);
    return x.length === y.length && x.every((byte, index) => byte === y[index]);
};

const FIELD_LABELS = {
    name: 'Name',
    roleInstruction: 'Role instruction',
    reminderMessage: 'Reminder message',
    initialMessages: 'Initial messages',
    scene: 'Scene',
    userCharacter: 'User character',
    systemCharacter: 'System character',
    loreBookUrls: 'Lore book URLs',
    imagePromptPrefix: 'Image prompt prefix',
    imagePromptSuffix: 'Image prompt suffix',
    imagePromptTriggers: 'Image prompt triggers',
    customCode: 'Custom code'
};

// Catalog text can carry UTF-8 read as Latin-1
function decodeText(text) {
    try {
        return decodeURIComponent(escape(text));
    } catch {
        return text;
    }
}

const isBlank = value => value == null || value === '' || (Array.isArray(value) && !value.length)
    || (typeof value === 'object' && !Array.isArray(value) && !Object.keys(value).length);

// Read-only view of the share file's content fields, and the text the AI suggestion works from
function describeContent(character) {
    const fields = [];
    for (const key of CONTENT_FIELDS) {
        const value = character[key];
        if (isBlank(value)) continue;
        fields.push({ key, label: FIELD_LABELS[key] || key, text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) });
    }
    const firstMessage = Array.isArray(character.initialMessages) ? character.initialMessages[0]?.content : '';
    const excerpt = [character.roleInstruction, character.reminderMessage, firstMessage]
        .filter(text => typeof text === 'string' && text.trim())
        .join('\n\n')
        .slice(0, 4000);
    return { fields, excerpt };
}

function newForm(mode, character = null) {
    const rating = character?.is_nsfw ? 'nsfw' : 'sfw';
    return {
        mode,
        character,
        // Share file
        linkInput: '', source: null, loadedLink: '', fileName: '', shareBytes: null, shareName: '',
        content: null, loadingShare: false, shareError: '',
        // Details
        name: character ? decodeText(character.name || '') : '',
        description: '', rating, originalRating: rating, tags: {},
        aiSuggested: false, suggesting: false, suggestError: '',
        // Image: `blob` is the avatar to send (null keeps the current one on an edit)
        avatar: { blob: null, previewUrl: '', currentUrl: '', error: '' },
        nsfw: { state: 'idle', flagged: false },
        submitting: false, submitError: ''
    };
}

document.addEventListener('DOMContentLoaded', async () => {
    await mountPage({
        components: { 'character-form': CharacterForm },
        setup() {
            return {
                stTheme: piniaTheme(),
                stSite: piniaSiteConfig(),
                stUser: piniaUser()
            };
        },
        created() {
            piniaTheme().initTheme();
        },
        data() {
            return {
                // Data
                characters: [],
                categories: [],
                submissions: [],
                nsfwToken: null,
                nsfwImages: {},      // image_path -> object URL
                nsfwImagesVersion: null, // the assetVersion those object URLs were loaded with
                // Catalog version, appended to the asset URLs of these (the viewer's own) characters so an edit is not
                // hidden behind the Worker's long asset cache
                assetVersion: null,
                loading: true,
                loadError: '',
                now: Date.now(),

                // Views: the list, or the form of one character
                view: 'list',
                form: null,

                // Delete confirmation
                deleteTarget: null,
                deleting: false,
                deleteError: '',

                // Session handling
                loadedUserId: null,
                retryAfterLogin: null,
                initPromise: null,

                // Bookkeeping: the poll timer, and the latest image job (older ones are ignored)
                pollTimer: null,
                polling: false,
                avatarJob: 0
            };
        },
        computed: {
            userId() {
                return this.stUser.userData?.id || null;
            },

            nsfwMode() {
                return nsfwMode(this.stUser.userData, this.stUser.userIsLoggedIn);
            },

            // The user's characters from the catalog plus submissions that have no catalog row (yet)
            items() {
                const mine = this.characters.filter(character => character.author_id === this.userId);
                const latest = new Map();
                for (const submission of this.submissions) {
                    if (submission.character_id && !latest.has(submission.character_id)) latest.set(submission.character_id, submission);
                }

                const items = mine.map(character => ({ key: character.id, character, submission: latest.get(character.id) || null }));

                const known = new Set(mine.map(character => character.id));
                for (const submission of this.submissions) {
                    if (known.has(submission.character_id) || submission.action === 'delete') continue;
                    const age = this.now - Date.parse(submission.created_at);
                    const show = submission.status === 'queued'
                        || (submission.status === 'failed' && age < RECENT_FAILED_MS)
                        || (submission.status === 'published' && age < 10 * 60 * 1000);
                    if (show) items.push({ key: submission.id, character: null, submission });
                }

                const rank = item => (item.submission?.status === 'queued' ? 0 : 1);
                return items.sort((a, b) => rank(a) - rank(b)
                    || this.itemName(a).localeCompare(this.itemName(b)));
            },

            // Keep polling while something is queued, or was published a moment ago and the catalog does not show it yet
            needsPolling() {
                return this.submissions.some(submission => submission.status === 'queued') || this.waitingForCatalog();
            },

            /* --------------------------------- Form -------------------------------- */
            // Why the rating cannot be changed: the image looks NSFW, or an NSFW character
            // needs a passing image check before it can become SFW
            ratingLock() {
                const form = this.form;
                if (!form) return null;
                if (form.nsfw.flagged) return 'flagged';
                if (form.mode === 'edit' && form.originalRating === 'nsfw' && form.nsfw.state !== 'done') {
                    return form.nsfw.state === 'checking' ? 'checking' : 'unverified';
                }
                return null;
            },

            shareUrl() {
                const form = this.form;
                if (!form?.shareBytes) return null;
                if (form.source === 'link') return panelShareUrl(form.loadedLink, form.shareName);
                return panelShareUrl(form.linkInput, form.shareName) || panelShareUrl(form.fileName, form.shareName);
            },

            // File mode: the pasted link must be the link of the dropped file (its name carries the file id)
            linkMismatch() {
                const form = this.form;
                if (!form?.shareBytes || form.source !== 'file') return false;
                const fileId = /[0-9a-f]{32}/i.exec(form.fileName)?.[0].toLowerCase();
                const linkId = shareFileId(form.linkInput);
                return !!fileId && !!linkId && fileId !== linkId;
            },

            tagCount() {
                return Object.values(this.form?.tags || {}).reduce((sum, list) => sum + list.length, 0);
            },

            formView() {
                const form = this.form;
                if (!form) return {};

                const needsShareLink = !!form.shareBytes && !this.shareUrl;
                const hasAvatar = !!form.avatar.blob || form.mode === 'edit';
                const hasContent = form.mode === 'edit' || !!form.shareBytes;
                return {
                    ratingLock: this.ratingLock,
                    needsShareLink,
                    linkMismatch: this.linkMismatch,
                    shareUrl: this.shareUrl,
                    tagCount: this.tagCount,
                    maxTags: MAX_TAGS,
                    maxDescription: MAX_DESCRIPTION,
                    canSuggest: !!form.name && !!(form.content?.excerpt || form.description.trim()),
                    canPublish: hasContent && hasAvatar && !needsShareLink && !this.linkMismatch && !form.submitting && !form.loadingShare
                        && form.nsfw.state !== 'checking' && this.tagCount <= MAX_TAGS
                        && form.description.length <= MAX_DESCRIPTION
                };
            }
        },
        watch: {
            'stUser.userIsLoggedIn'(loggedIn) {
                if (!loggedIn) this.reset();
            },

            ratingLock(lock) {
                if (lock && this.form) this.form.rating = 'nsfw';
            },

            needsPolling(needed) {
                this.stopPolling();
                if (needed) this.pollTimer = setInterval(() => this.poll(), POLL_MS);
            }
        },
        methods: {
            isNsfwContent,

            /* --------------------------------- Session -------------------------------- */
            openLogin() {
                const modal = document.getElementById('loginModal');
                if (modal) bootstrap.Modal.getOrCreateInstance(modal).show();
            },

            closeLogin() {
                const modal = document.getElementById('loginModal');
                if (modal) bootstrap.Modal.getInstance(modal)?.hide();
            },

            // Logged in through the modal (or the session came back): load the page and retry what failed with a 401
            async onSignedIn(session) {
                if (this.loadedUserId !== session.user.id) {
                    await this.stUser.getUser(true);
                    this.closeLogin();
                    await this.init();
                } else if (this.retryAfterLogin) {
                    this.closeLogin();
                }

                const retry = this.retryAfterLogin;
                this.retryAfterLogin = null;
                if (retry) retry();
            },

            // Show an error in `form[field]`; a 401 reopens the login and `retry` runs once it succeeds
            fail(error, target, field, retry) {
                target[field] = describeError(error);
                if (error?.status === 401) {
                    this.retryAfterLogin = retry;
                    this.openLogin();
                } else if (!(error instanceof PanelError)) {
                    console.error(error);
                }
            },

            reset() {
                this.stopPolling();
                this.characters = [];
                this.submissions = [];
                this.nsfwImages = {};
                this.nsfwToken = null;
                this.loadedUserId = null;
                this.closeForm();
            },

            /* ----------------------------------- Data ---------------------------------- */
            // One load at a time: the sign-in event and mounted() can both ask for it
            init() {
                this.initPromise ??= this.load().finally(() => { this.initPromise = null; });
                return this.initPromise;
            },

            async load() {
                this.loadedUserId =this.stUser.userData?.id || (await supabase.auth.getSession()).data.session?.user.id || null;
                this.loading = true;
                this.loadError = '';
                try {
                    const [characters, categories] = await Promise.all([
                        loadCatalog({ force: true }),
                        loadCategories().catch(error => {
                            console.error('Failed to load categories:', error);
                            return [];
                        }),
                        this.refreshSubmissions()
                    ]);
                    this.characters = characters;
                    this.assetVersion = catalogVersion();
                    this.categories = categories;
                    this.nsfwToken = this.nsfwMode === 'locked' ? null : await getNsfwToken();
                    this.loadNsfwImages();
                } catch (error) {
                    console.error('Failed to load characters:', error);
                    this.loadError = 'Could not load your characters. Try again in a moment.';
                } finally {
                    this.loading = false;
                }
            },

            async refreshSubmissions() {
                const { data, error } = await supabase
                    .from('character_submissions')
                    .select('id, character_id, share_file_id, action, status, error, created_at, updated_at')
                    .order('created_at', { ascending: false })
                    .limit(100);
                if (error) {
                    console.error('Failed to load submissions:', error);
                    return;
                }
                this.submissions = data || [];
                this.now = Date.now();
            },

            // A submission published in the last minutes whose effect the catalog does not show yet
            // (create/update: the character is not among the author's rows; delete: it still is)
            waitingForCatalog() {
                const ids = new Set(this.characters.filter(character => character.author_id === this.userId).map(character => character.id));
                return this.submissions.some(submission => {
                    if (submission.status !== 'published' || !submission.character_id) return false;
                    if (this.now - Date.parse(submission.updated_at || submission.created_at) >= CATALOG_WAIT_MS) return false;
                    return submission.action === 'delete' ? ids.has(submission.character_id) : !ids.has(submission.character_id);
                });
            },

            async reloadCatalog() {
                try {
                    this.characters = await loadCatalog({ force: true });
                    this.assetVersion = catalogVersion();
                    this.loadNsfwImages();
                } catch (error) {
                    console.warn('Catalog refresh failed:', error);
                }
            },

            // Every 15 s while needed (not in a hidden tab); reloads the catalog when a submission finishes or while the catalog lags
            async poll() {
                if (this.polling || document.hidden) return;
                this.polling = true;
                try {
                    const queuedBefore = new Set(this.submissions.filter(s => s.status === 'queued').map(s => s.id));
                    await this.refreshSubmissions();
                    const finished = this.submissions.some(s => queuedBefore.has(s.id) && s.status !== 'queued');
                    if (finished || this.waitingForCatalog()) await this.reloadCatalog();
                } finally {
                    this.polling = false;
                }
            },

            // Back in the tab: catch up at once instead of waiting for the next tick
            onVisible() {
                if (!document.hidden && this.needsPolling) this.poll();
            },

            stopPolling() {
                clearInterval(this.pollTimer);
                this.pollTimer = null;
            },

            /* ----------------------------------- List ---------------------------------- */
            itemName(item) {
                return item.character ? decodeText(item.character.name || '') || 'Unnamed character' : 'New character';
            },

            badge(item) {
                const submission = item.submission;
                if (!submission) return null;

                const age = this.now - Date.parse(submission.created_at);
                const done = this.now - Date.parse(submission.updated_at || submission.created_at);
                if (submission.status === 'queued') {
                    if (age > STUCK_MS) return { kind: 'stuck', label: 'Stuck after 30 min' };
                    return { kind: 'queued', label: submission.action === 'delete' ? 'Deleting...' : 'Publishing...' };
                }
                if (submission.status === 'published' && done < RECENT_PUBLISHED_MS) return { kind: 'published', label: 'Published' };
                if (submission.status === 'failed' && age < RECENT_FAILED_MS) {
                    return { kind: 'failed', label: `Failed: ${describeSubmissionError(submission.error)}` };
                }
                return null;
            },

            isBusy(item) {
                return item.submission?.status === 'queued';
            },

            imageUrl(character) {
                return isNsfwContent(character) ? this.nsfwImages[character.image_path] || null : imageUrlFor(character, this.assetVersion);
            },

            isBlurred(character) {
                return isNsfwContent(character) && this.nsfwMode === 'blurred';
            },

            // NSFW images are fetched with the token in a header (no shareable URL)
            loadNsfwImages() {
                if (!this.nsfwToken) return;
                // A new catalog version: the images may have changed, load them again
                if (this.nsfwImagesVersion !== this.assetVersion) {
                    this.nsfwImages = {};
                    this.nsfwImagesVersion = this.assetVersion;
                }
                const version = this.assetVersion;
                for (const character of this.characters) {
                    const path = character.image_path;
                    if (character.author_id !== this.userId || !path || !isNsfwContent(character) || path in this.nsfwImages) continue;
                    this.nsfwImages = { ...this.nsfwImages, [path]: null };
                    loadProtectedImage(character, this.nsfwToken, version).then(url => {
                        if (version === this.nsfwImagesVersion) this.nsfwImages = { ...this.nsfwImages, [path]: url };
                    });
                }
            },

            when(value) {
                return value ? new Date(value).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '';
            },

            /* ---------------------------------- Forms ---------------------------------- */
            startCreate() {
                this.closeForm();
                this.form = newForm('create');
                this.view = 'form';
            },

            async startEdit(item) {
                if (!item.character || this.isBusy(item)) return;
                this.closeForm();
                const character = item.character;
                this.form = newForm('edit', character);
                const form = this.form; // the reactive proxy: changes made through it update the page
                this.view = 'form';
                form.avatar.currentUrl = this.imageUrl(character) || '';
                form.description = character.description || '';
                form.tags = this.tagsFrom(character.categories);

                // The catalog row is the fresh source (the manifest sits behind the Worker's long cache and may be
                // older). The manifest is read only when the row has no tags, to recover their spelling and categories.
                const path = String(character.download_path || '').split('/').slice(0, -1).join('/');
                if (path && !Object.keys(form.tags).length) {
                    try {
                        const manifest = JSON.parse(await fetchRepoFile(`${path}/manifest.json`, this.nsfwToken, this.assetVersion));
                        if (this.form !== form) return;
                        if (!form.description && manifest.description) form.description = manifest.description;
                        form.tags = this.tagsFrom(manifest.categories);
                    } catch (error) {
                        console.warn('Could not read the manifest, using the catalog data:', error);
                    }
                }

                // Switching NSFW to SFW needs a passing check of the current image
                if (form.originalRating === 'nsfw') this.checkCurrentImage(form, character);
            },

            // { category: string | string[] } of a manifest or catalog row -> { category name: labels }
            tagsFrom(categories) {
                const tags = {};
                for (const [name, value] of Object.entries(categories || {})) {
                    const key = categoryKey(name);
                    if (key === 'rating') continue;
                    const entry = this.categories.find(category => category.key === key);
                    const labels = [].concat(value ?? [])
                        .filter(tag => typeof tag === 'string' && tag.trim())
                        .map(tag => entry?.labels.get(tag.trim().toLowerCase()) ?? tag.trim());
                    if (!labels.length) continue;
                    const target = tags[entry?.name || name] ??= [];
                    labels.forEach(label => { if (!target.some(tag => tag.toLowerCase() === label.toLowerCase())) target.push(label); });
                }
                return tags;
            },

            closeForm() {
                const preview = this.form?.avatar.previewUrl;
                if (preview) URL.revokeObjectURL(preview);
                this.avatarJob += 1;
                this.form = null;
                this.view = 'list';
            },

            /* -------------------------------- Share file ------------------------------- */
            async loadLink() {
                const form = this.form;
                const link = form.linkInput.trim();
                form.shareError = '';
                if (!shareFileId(link)) {
                    form.shareError = describeError({ code: 'invalid-link' });
                    return;
                }

                form.loadingShare = true;
                try {
                    const bytes = await fetchShareFile(link);
                    await this.applyShare(form, bytes, { source: 'link', link });
                } catch (error) {
                    this.fail(error, form, 'shareError', () => this.loadLink());
                } finally {
                    form.loadingShare = false;
                }
            },

            async loadFile(file) {
                const form = this.form;
                form.shareError = '';
                form.loadingShare = true;
                try {
                    if (file.size > MAX_SHARE_BYTES) throw new PanelError('too-large');
                    await this.applyShare(form, await file.arrayBuffer(), { source: 'file', fileName: file.name });
                } catch (error) {
                    this.fail(error, form, 'shareError', null);
                } finally {
                    form.loadingShare = false;
                }
            },

            // Parse the share file, show its content and take its image
            async applyShare(form, bytes, { source, link = '', fileName = '' }) {
                if (bytes.byteLength > MAX_SHARE_BYTES) throw new PanelError('too-large');

                let character;
                try {
                    ({ character } = await readShareFile(bytes));
                } catch (error) {
                    throw new PanelError(error.message);
                }

                form.shareBytes = bytes;
                form.source = source;
                form.loadedLink = link;
                form.fileName = fileName;
                form.shareName = String(character.name ?? '');
                form.content = describeContent(character);
                if (form.mode === 'create') form.name = decodeText(form.shareName);

                const avatar = avatarSource(character);
                if (avatar.kind === 'data') await this.setAvatar(form, avatar.dataUrl);
                else if (avatar.kind === 'url') await this.setAvatar(form, avatar.url);
                else if (form.mode === 'create' && !form.avatar.blob) form.avatar.error = 'This character has no image. Upload one.';
            },

            /* ----------------------------------- Image --------------------------------- */
            async setAvatar(form, input) {
                const job = ++this.avatarJob;
                form.avatar.error = '';

                let webp;
                try {
                    webp = await toAvatarWebp(input);
                    if (webp.size > MAX_AVATAR_BYTES) throw new PanelError('avatar-too-large');
                } catch (error) {
                    if (job !== this.avatarJob) return;
                    const known = ['avatar-fetch-failed', 'webp-unsupported', 'avatar-too-large'];
                    form.avatar.error = describeError({ code: known.includes(error.message) ? error.message : 'avatar-unreadable' });
                    return;
                }
                if (job !== this.avatarJob) return;

                if (form.avatar.previewUrl) URL.revokeObjectURL(form.avatar.previewUrl);
                form.avatar.blob = webp;
                form.avatar.previewUrl = URL.createObjectURL(webp);
                await this.checkImage(form, webp, job);
            },

            onAvatarFile(file) {
                return this.setAvatar(this.form, file);
            },

            // nsfwjs on the image; a model that cannot load never blocks publishing, but never unlocks SFW either
            async checkImage(form, blob, job) {
                form.nsfw = { state: 'checking', flagged: false };
                try {
                    const result = await classifyAvatar(blob);
                    if (job !== this.avatarJob) return;
                    form.nsfw = { state: 'done', flagged: result.nsfw };
                } catch (error) {
                    console.warn('NSFW check unavailable:', error);
                    if (job !== this.avatarJob) return;
                    form.nsfw = { state: 'unavailable', flagged: false };
                }
                if (form.nsfw.flagged) form.rating = 'nsfw';
            },

            async checkCurrentImage(form, character) {
                const job = ++this.avatarJob;
                form.nsfw = { state: 'checking', flagged: false };
                try {
                    const url = isNsfwContent(character) ? await loadProtectedImage(character, this.nsfwToken, this.assetVersion) : imageUrlFor(character, this.assetVersion);
                    if (!url) throw new Error('The current image is not available');
                    if (job === this.avatarJob && this.form === form) form.avatar.currentUrl = url;
                    const response = await fetch(url);
                    if (!response.ok) throw new Error(`Image request failed (${response.status})`);
                    await this.checkImage(form, await response.blob(), job);
                } catch (error) {
                    console.warn('NSFW check unavailable:', error);
                    if (job === this.avatarJob) form.nsfw = { state: 'unavailable', flagged: false };
                }
            },

            /* ---------------------------------- Suggest -------------------------------- */
            async suggest() {
                const form = this.form;
                form.suggesting = true;
                form.suggestError = '';
                try {
                    const result = await suggestTags({ name: form.name, excerpt: form.content?.excerpt || form.description });
                    if (this.form !== form) return;
                    const applied = this.applySuggestion(form, result);
                    ToastUtils.showToast(applied ? 'Suggestions added. Review them before publishing.' : 'No new suggestions this time.', 'Suggest', 'info');
                } catch (error) {
                    this.fail(error, form, 'suggestError', () => this.suggest());
                } finally {
                    form.suggesting = false;
                }
            },

            // Fills an empty description and adds tags that are already in categories.json, fit the rating and stay under the cap
            applySuggestion(form, { description, tags }) {
                let applied = false;
                if (description && !form.description.trim()) {
                    form.description = String(description).slice(0, MAX_DESCRIPTION);
                    applied = true;
                }

                const nsfwAllowed = form.rating === 'nsfw';
                for (const [name, list] of Object.entries(tags || {})) {
                    const entry = this.categories.find(category => category.key === categoryKey(name));
                    if (!entry || entry.key === 'rating' || (entry.nsfwOnly && !nsfwAllowed)) continue;
                    for (const tag of [].concat(list)) {
                        const lower = String(tag).trim().toLowerCase();
                        if (!entry.labels.has(lower) || this.tagCount >= MAX_TAGS || (!nsfwAllowed && entry.nsfwTags.has(lower))) continue;
                        const target = form.tags[entry.name] ??= [];
                        if (target.some(existing => existing.toLowerCase() === lower)) continue;
                        target.push(entry.labels.get(lower));
                        applied = true;
                    }
                    if (!form.tags[entry.name]?.length) delete form.tags[entry.name];
                }
                if (applied) form.aiSuggested = true;
                return applied;
            },

            /* ---------------------------------- Publish -------------------------------- */
            // Tags for the request: NSFW-only ones are dropped from an SFW character
            payloadTags(form) {
                const nsfw = form.rating === 'nsfw';
                const tags = {};
                for (const [name, list] of Object.entries(form.tags)) {
                    const entry = this.categories.find(category => category.name === name);
                    if (!nsfw && entry?.nsfwOnly) continue;
                    const kept = list.filter(tag => nsfw || !entry?.nsfwTags.has(tag.toLowerCase()));
                    if (kept.length) tags[name] = kept;
                }
                return tags;
            },

            // Fetches the share file behind the link and compares it with the dropped file, byte for byte
            async verifyShareLink(form) {
                let remote;
                try {
                    remote = await fetchShareFile(this.shareUrl);
                } catch (error) {
                    if (error?.status === 401) throw error;
                    throw new PanelError('share-file-unavailable');
                }
                if (!sameBytes(remote, form.shareBytes)) throw new PanelError('share-link-mismatch');
            },

            async publish() {
                const form = this.form;
                if (!this.formView.canPublish) return;
                form.submitting = true;
                form.submitError = '';

                try {
                    // A dropped file must be the one behind the pasted link, or the build rejects it a minute later
                    if (form.shareBytes && form.source === 'file') await this.verifyShareLink(form);
                    const editing = form.mode === 'edit';
                    const meta = {
                        action: editing ? 'update' : 'create',
                        ...(editing ? { characterId: form.character.id } : {}),
                        ...(form.shareBytes ? { shareUrl: this.shareUrl } : {}),
                        form: {
                            description: form.description.trim(),
                            rating: form.rating,
                            tags: this.payloadTags(form),
                            aiSuggested: form.aiSuggested
                        },
                        imageNsfw: form.nsfw.flagged
                    };
                    await submitCharacter({
                        meta,
                        shareGz: form.shareBytes ? bytesToBase64(form.shareBytes) : undefined,
                        avatarWebp: form.avatar.blob ? bytesToBase64(await form.avatar.blob.arrayBuffer()) : undefined
                    });

                    ToastUtils.showToast(
                        editing ? 'Your changes are being published. This takes about a minute.' : 'Your character is being published. This takes about a minute.',
                        'Submitted', 'success'
                    );
                    this.closeForm();
                    await this.refreshSubmissions();
                } catch (error) {
                    this.fail(error, form, 'submitError', () => this.publish());
                } finally {
                    form.submitting = false;
                }
            },

            /* ----------------------------------- Delete -------------------------------- */
            askDelete(item) {
                if (!item.character || this.isBusy(item)) return;
                this.deleteTarget = item;
                this.deleteError = '';
                bootstrap.Modal.getOrCreateInstance(this.$refs.deleteModal).show();
            },

            async confirmDelete() {
                const item = this.deleteTarget;
                if (!item) return;
                this.deleting = true;
                this.deleteError = '';
                try {
                    await submitCharacter({ meta: { action: 'delete', characterId: item.character.id } });
                    bootstrap.Modal.getOrCreateInstance(this.$refs.deleteModal).hide();
                    ToastUtils.showToast('The character is being removed. This takes about a minute.', 'Submitted', 'success');
                    await this.refreshSubmissions();
                } catch (error) {
                    this.fail(error, this, 'deleteError', () => this.confirmDelete());
                } finally {
                    this.deleting = false;
                }
            }
        },
        beforeUnmount() {
            document.removeEventListener('visibilitychange', this.onVisible);
            this.stopPolling();
        },
        async mounted() {
            document.addEventListener('visibilitychange', this.onVisible);
            await this.stUser.getUser();

            // Deferred: supabase-js must not be called from inside its own auth callback
            supabase.auth.onAuthStateChange((event, session) => {
                if (event === 'SIGNED_IN' && session) setTimeout(() => this.onSignedIn(session), 0);
            });

            if (this.stUser.userIsLoggedIn) await this.init();
            else this.openLogin();
        }
    });
});
