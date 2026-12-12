/**
 * The create / edit form of the My characters page.
 *
 * The state object (`form`) is owned and filled by the page (my-characters.js); this
 * component edits its description, rating and tags in place and reports everything else
 * (loading a link or file, suggesting tags, uploading an avatar, publishing) as events.
 */

const COLLAPSED_CHARS = 280;
const MAX_TAG_RESULTS = 10;

const RATING_NOTES = {
    flagged: 'This image looks NSFW, so the character is published as NSFW.',
    checking: 'Checking the image...',
    unverified: 'This character stays NSFW unless the image check passes. The check is unavailable right now.'
};

export default {
    name: 'CharacterForm',
    props: {
        form: { type: Object, required: true },
        // Computed by the page: { ratingLock, linkMismatch, canPublish, shareUrl, needsShareLink, tagCount, maxTags, maxDescription, canSuggest }
        view: { type: Object, required: true },
        categories: { type: Array, default: () => [] }
    },
    emits: ['load-link', 'load-file', 'avatar-file', 'suggest', 'publish', 'cancel'],
    data() {
        return {
            dragOver: false,
            replaceOpen: false,
            expanded: {},
            tagQuery: '',
            tagIndex: 0
        };
    },
    computed: {
        isEdit() {
            return this.form.mode === 'edit';
        },

        ratingNote() {
            return RATING_NOTES[this.view.ratingLock] || '';
        },

        tagGroups() {
            return Object.entries(this.form.tags).filter(([, list]) => list.length);
        },

        // Autocomplete: known tags matching the text, without the ones already chosen
        tagResults() {
            const query = this.tagQuery.trim().toLowerCase();
            if (!query) return [];

            const nsfwAllowed = this.form.rating === 'nsfw';
            const results = [];
            for (const category of this.categories) {
                if (category.key === 'rating' || (category.nsfwOnly && !nsfwAllowed)) continue;
                const chosen = new Set((this.form.tags[category.name] || []).map(tag => tag.toLowerCase()));
                for (const [lower, label] of category.labels) {
                    if (!lower.includes(query) || chosen.has(lower)) continue;
                    if (!nsfwAllowed && category.nsfwTags.has(lower)) continue;
                    results.push({ category: category.name, label, starts: lower.startsWith(query) });
                }
            }
            results.sort((a, b) => b.starts - a.starts || a.label.localeCompare(b.label));
            return results.slice(0, MAX_TAG_RESULTS);
        },

        avatarSrc() {
            return this.form.avatar.previewUrl || this.form.avatar.currentUrl || 'assets/empty_avatar.png';
        },

        stateLabel() {
            return this.isEdit ? 'Save changes' : 'Publish';
        }
    },
    watch: {
        tagResults() {
            this.tagIndex = 0;
        }
    },
    methods: {
        /* ------------------------------ Share file ------------------------------ */
        onDrop(event) {
            this.dragOver = false;
            const file = event.dataTransfer?.files?.[0];
            if (file) this.$emit('load-file', file);
        },

        onFilePicked(event) {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) this.$emit('load-file', file);
        },

        onAvatarPicked(event) {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) this.$emit('avatar-file', file);
        },

        /* ------------------------------ Content view ---------------------------- */
        isLong(field) {
            return field.text.length > COLLAPSED_CHARS;
        },

        shownText(field) {
            return this.expanded[field.key] || !this.isLong(field) ? field.text : `${field.text.slice(0, COLLAPSED_CHARS)}...`;
        },

        toggleField(field) {
            this.expanded = { ...this.expanded, [field.key]: !this.expanded[field.key] };
        },

        /* ---------------------------------- Tags -------------------------------- */
        addTag(result) {
            if (this.view.tagCount >= this.view.maxTags) return;
            const list = this.form.tags[result.category] ??= [];
            if (!list.some(tag => tag.toLowerCase() === result.label.toLowerCase())) list.push(result.label);
            this.tagQuery = '';
        },

        removeTag(category, tag) {
            const list = this.form.tags[category].filter(item => item !== tag);
            if (list.length) this.form.tags[category] = list;
            else delete this.form.tags[category];
        },

        moveTagIndex(step) {
            const count = this.tagResults.length;
            if (count) this.tagIndex = (this.tagIndex + step + count) % count;
        },

        pickHighlightedTag() {
            const result = this.tagResults[this.tagIndex];
            if (result) this.addTag(result);
        }
    },
    template: `
    <form class="mc-form" @submit.prevent="$emit('publish')" novalidate>

        <!-- Share file -->
        <section class="mc-group">
            <h2 v-if="!isEdit" class="mc-group-title">Character file</h2>
            <template v-else>
                <button v-if="!replaceOpen && !form.content" type="button" class="btn btn-tonal" @click="replaceOpen = true">
                    <i class="fa-solid fa-file-import me-2"></i>Replace the content from a new link or file
                </button>
                <p v-if="replaceOpen || form.content" class="settings-hint">
                    Content (prompt, messages, scene...) is edited in Perchance, then imported here again.
                </p>
            </template>

            <div v-if="!isEdit || replaceOpen || form.content" class="mc-source">
                <label class="form-label" for="mc-link">Share link</label>
                <div class="input-group">
                    <input id="mc-link" type="url" class="form-control" v-model="form.linkInput"
                        placeholder="https://perchance.org/ai-character-chat?data=..."
                        :disabled="form.loadingShare" @keydown.enter.prevent="$emit('load-link')">
                    <button type="button" class="btn btn-tonal" :disabled="form.loadingShare || !form.linkInput.trim()"
                        @click="$emit('load-link')">
                        <span v-if="form.loadingShare" class="spinner-border spinner-border-sm me-2"></span>Load
                    </button>
                </div>

                <div class="mc-drop" :class="{ over: dragOver }" @dragover.prevent="dragOver = true"
                    @dragleave="dragOver = false" @drop.prevent="onDrop">
                    <i class="fa-solid fa-file-arrow-up"></i>
                    <span>Or drop the character's <code>.gz</code> file here, or
                        <label class="mc-pick" for="mc-file">choose a file</label></span>
                    <input id="mc-file" type="file" class="visually-hidden" accept=".gz,application/gzip,application/x-gzip"
                        @change="onFilePicked">
                </div>

                <p v-if="form.shareError" class="mc-error" role="alert"><i class="fa-solid fa-circle-exclamation"></i>{{ form.shareError }}</p>
                <p v-if="view.linkMismatch" class="mc-error" role="alert">
                    <i class="fa-solid fa-circle-exclamation"></i>
                    The share link does not match this file. Paste the link you got when sharing this character.
                </p>
                <p v-if="view.needsShareLink" class="mc-error" role="alert">
                    <i class="fa-solid fa-circle-exclamation"></i>
                    Also paste the character's share link above: the catalog links to Perchance with it.
                </p>
            </div>
        </section>

        <!-- Content, read only -->
        <section v-if="form.content" class="mc-group">
            <h2 class="mc-group-title">Content <small>Read only. Change it in Perchance and import it again.</small></h2>
            <dl class="mc-content">
                <template v-for="field in form.content.fields" :key="field.key">
                    <dt>{{ field.label }}</dt>
                    <dd>
                        <pre class="mc-text">{{ shownText(field) }}</pre>
                        <button v-if="isLong(field)" type="button" class="btn btn-link mc-more p-0" @click="toggleField(field)">
                            {{ expanded[field.key] ? 'Show less' : 'Show more' }}
                        </button>
                    </dd>
                </template>
            </dl>
        </section>
        <section v-else-if="isEdit" class="mc-group">
            <h2 class="mc-group-title">Content</h2>
            <p class="settings-hint mb-0">The content of <strong>{{ form.name }}</strong> stays as it is. Import a new link or file above to change it.</p>
        </section>

        <template v-if="form.content || isEdit">
            <!-- Details -->
            <section class="mc-group">
                <h2 class="mc-group-title">Details</h2>

                <div class="mb-3">
                    <div class="d-flex flex-wrap align-items-end justify-content-between gap-2 mb-1">
                        <label class="form-label mb-0" for="mc-description">Description</label>
                        <button type="button" class="btn btn-tonal btn-sm" :disabled="!view.canSuggest || form.suggesting"
                            @click="$emit('suggest')">
                            <span v-if="form.suggesting" class="spinner-border spinner-border-sm me-2"></span>
                            <i v-else class="fa-solid fa-wand-magic-sparkles me-2"></i>Suggest
                        </button>
                    </div>
                    <textarea id="mc-description" class="form-control" rows="4" v-model="form.description"
                        :maxlength="view.maxDescription" placeholder="A short summary of the character..."></textarea>
                    <div class="mc-counter">{{ form.description.length }} / {{ view.maxDescription }}</div>
                    <p v-if="form.suggestError" class="mc-error" role="alert"><i class="fa-solid fa-circle-exclamation"></i>{{ form.suggestError }}</p>
                </div>

                <div class="mb-3">
                    <label class="form-label" for="mc-rating">Rating</label>
                    <select id="mc-rating" class="form-select mc-rating" v-model="form.rating" :disabled="!!view.ratingLock">
                        <option value="sfw">SFW</option>
                        <option value="nsfw">NSFW</option>
                    </select>
                    <p v-if="ratingNote" class="settings-hint mt-1 mb-0"><i class="fa-solid fa-lock me-1"></i>{{ ratingNote }}</p>
                </div>

                <div>
                    <label class="form-label" for="mc-tags">Tags <span class="mc-counter-inline">{{ view.tagCount }} / {{ view.maxTags }}</span></label>

                    <div v-if="tagGroups.length" class="mc-tags">
                        <div v-for="[category, list] in tagGroups" :key="category" class="mc-tag-group">
                            <span class="mc-tag-category">{{ category }}</span>
                            <span v-for="tag in list" :key="tag" class="mc-chip">
                                {{ tag }}
                                <button type="button" :aria-label="'Remove ' + tag" @click="removeTag(category, tag)"><i class="fa-solid fa-xmark"></i></button>
                            </span>
                        </div>
                    </div>

                    <div class="mc-autocomplete">
                        <input id="mc-tags" type="text" class="form-control" v-model="tagQuery" autocomplete="off"
                            :disabled="view.tagCount >= view.maxTags"
                            placeholder="Search tags: personality, species, genre..."
                            role="combobox" :aria-expanded="tagResults.length > 0" aria-controls="mc-tag-results"
                            @keydown.down.prevent="moveTagIndex(1)" @keydown.up.prevent="moveTagIndex(-1)"
                            @keydown.enter.prevent="pickHighlightedTag" @keydown.esc="tagQuery = ''">
                        <ul v-if="tagResults.length" id="mc-tag-results" class="mc-results" role="listbox">
                            <li v-for="(result, index) in tagResults" :key="result.category + result.label"
                                :class="{ active: index === tagIndex }" role="option" :aria-selected="index === tagIndex"
                                @mousedown.prevent="addTag(result)" @mouseenter="tagIndex = index">
                                <span>{{ result.label }}</span><small>{{ result.category }}</small>
                            </li>
                        </ul>
                        <p v-else-if="tagQuery.trim()" class="settings-hint mt-1 mb-0">No tag matches "{{ tagQuery.trim() }}".</p>
                    </div>
                    <p v-if="form.rating === 'sfw'" class="settings-hint mt-1 mb-0">NSFW tags are only available on NSFW characters.</p>
                </div>
            </section>

            <!-- Image -->
            <section class="mc-group">
                <h2 class="mc-group-title">Image</h2>
                <div class="mc-avatar-row">
                    <img class="mc-avatar" :src="avatarSrc" alt="" onerror="this.onerror=null; this.src='assets/empty_avatar.png'">
                    <div>
                        <label class="btn btn-tonal mb-2" for="mc-avatar-file"><i class="fa-solid fa-image me-2"></i>Upload an image</label>
                        <input id="mc-avatar-file" type="file" class="visually-hidden" accept="image/*" @change="onAvatarPicked">
                        <p class="settings-hint mb-0">
                            <template v-if="!form.avatar.previewUrl && !form.avatar.currentUrl && !isEdit">The character's own image is used when it has one. Otherwise upload one.</template>
                            <template v-else>Resized to 256 px and checked in your browser before it is sent.</template>
                        </p>
                        <p v-if="form.nsfw.state === 'checking'" class="settings-hint mt-1 mb-0">
                            <span class="spinner-border spinner-border-sm me-1"></span>Checking the image...
                        </p>
                        <p v-else-if="form.nsfw.state === 'unavailable'" class="settings-hint mt-1 mb-0">
                            The image check is unavailable. The character is published with the rating you picked.
                        </p>
                        <p v-if="form.avatar.error" class="mc-error" role="alert"><i class="fa-solid fa-circle-exclamation"></i>{{ form.avatar.error }}</p>
                    </div>
                </div>
            </section>

            <!-- Actions -->
            <footer class="mc-actions">
                <p v-if="form.submitError" class="mc-error mb-0 me-auto" role="alert"><i class="fa-solid fa-circle-exclamation"></i>{{ form.submitError }}</p>
                <button type="button" class="btn btn-ghost" :disabled="form.submitting" @click="$emit('cancel')">Cancel</button>
                <button type="submit" class="btn btn-primary" :disabled="!view.canPublish">
                    <span v-if="form.submitting" class="spinner-border spinner-border-sm me-2"></span>{{ stateLabel }}
                </button>
            </footer>
        </template>
    </form>`
};
