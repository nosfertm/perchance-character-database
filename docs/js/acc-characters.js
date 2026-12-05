import { piniaUser, piniaTheme, piniaSiteConfig } from './store.js';
import { mountPage } from './app-shell.js';
import { ToastUtils } from './utils.js';
import {
    loadCatalog, loadCategories, loadFavoriteIds, toggleFavorite, categoryKey,
    nsfwMode, getNsfwToken, imageUrlFor, isNsfwContent, loadProtectedImage, downloadRepoFile, trackClick
} from './catalog.js';

// Store scroll position before leaving, restored when the user comes back
window.addEventListener('beforeunload', () => {
    sessionStorage.setItem('scrollY', window.scrollY);
});

const DEFAULT_SORT = 'trending';
const PAGE_TARGET = 24;

const activityScore = character =>
    (character.chat_clicks || 0) + 2 * (character.download_clicks || 0) + 3 * (character.favorites_count || 0);

const SORT_OPTIONS = {
    alphabetical: { label: 'A-Z', compare: (a, b) => (a.name || '').localeCompare(b.name || '') },
    // Nothing fills trend_score yet, so ties fall back to overall activity
    trending: {
        label: 'Trending',
        compare: (a, b) => (b.trend_score || 0) - (a.trend_score || 0) || activityScore(b) - activityScore(a)
    },
    favorites: { label: 'Most favorited', compare: (a, b) => (b.favorites_count || 0) - (a.favorites_count || 0) },
    newest: { label: 'Newest', compare: (a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')) }
};

// Character category keys that are metadata, not filters
const isFilterCategory = key => !key.startsWith('features_');

const capitalizeWords = str => String(str || '').replace(/\b\w/g, c => c.toUpperCase());

// ACC Characters Vue.js Application
document.addEventListener('DOMContentLoaded', async () => {
    const params = new URLSearchParams(window.location.search);

    // Tags travel as repeated "tag=category:tagKey" params; unknown keys are pruned after loading
    const tagsFromUrl = () => {
        const selected = {};
        for (const value of params.getAll('tag')) {
            const split = value.indexOf(':');
            if (split <= 0 || split === value.length - 1) continue;
            const key = value.slice(0, split);
            selected[key] = [...new Set([...(selected[key] || []), value.slice(split + 1)])];
        }
        return selected;
    };
    const ratingsFromUrl = () => {
        const ratings = (params.get('rating') || '').split(',').filter(rating => rating === 'sfw' || rating === 'nsfw');
        return ratings.length ? [...new Set(ratings)] : ['sfw'];
    };

    await mountPage({
        setup() {
            return {
                stTheme: piniaTheme(),
                stSite: piniaSiteConfig(),
                stUser: piniaUser()
            };
        },
        data() {
            return {
                isFilterPanelOpen: false,
                loading: true,
                loadError: null,

                // Data
                characters: [],
                categories: [],
                favoriteIds: new Set(),

                // NSFW
                nsfwToken: null,
                nsfwImages: {},                 // image_path -> object URL
                revealedIds: new Set(),

                // Filters
                searchInput: params.get('q') || '',
                searchText: params.get('q') || '',
                selectedRatings: ratingsFromUrl(),
                selectedTags: tagsFromUrl(),    // { categoryKey: [tagKey, ...] }
                sortBy: SORT_OPTIONS[params.get('sort')] ? params.get('sort') : DEFAULT_SORT,
                sortOptions: SORT_OPTIONS,
                onlyFavorites: params.get('favorites') === 'true',

                // Pagination
                currentPage: Math.max(1, parseInt(params.get('page'), 10) || 1),
                gridColumns: 4
            };
        },
        computed: {
            nsfwMode() {
                return nsfwMode(this.stUser.userData, this.stUser.userIsLoggedIn);
            },

            // Logged-in users who chose "Hide" in the settings never see NSFW characters
            nsfwAllowed() {
                return !(this.stUser.userIsLoggedIn && this.stUser.userData?.show_nsfw === false);
            },

            showNsfwTags() {
                return this.nsfwAllowed && this.selectedRatings.includes('nsfw');
            },

            // Favorites applied as a flag on each character
            decoratedCharacters() {
                return this.characters.map(character => ({
                    ...character,
                    is_favorited: this.favoriteIds.has(character.id)
                }));
            },

            // Characters matching search + favorites, before rating and tag filters
            baseCharacters() {
                const search = this.searchText.trim().toLowerCase();
                return this.decoratedCharacters.filter(character => {
                    if (this.onlyFavorites && !character.is_favorited) return false;
                    if (!this.nsfwAllowed && character.is_nsfw) return false;
                    if (!search) return true;
                    return [character.name, character.description, character.author, character.author_id]
                        .some(field => field?.toLowerCase().includes(search));
                });
            },

            filteredCharacters() {
                return this.baseCharacters
                    .filter(character => this.matchesRating(character) && this.matchesTags(character))
                    .sort(SORT_OPTIONS[this.sortBy].compare);
            },

            // Whole rows only: about PAGE_TARGET cards, rounded up to the column count
            charactersPerPage() {
                return this.gridColumns * Math.ceil(PAGE_TARGET / this.gridColumns);
            },

            // Changes whenever a different set of cards is shown, so the grid animates in again
            pageKey() {
                return [this.currentPage, this.sortBy, this.searchText, this.selectedRatings.join(),
                    JSON.stringify(this.selectedTags)].join('|');
            },

            totalPages() {
                return Math.max(1, Math.ceil(this.filteredCharacters.length / this.charactersPerPage));
            },

            charactersToDisplay() {
                const start = (this.currentPage - 1) * this.charactersPerPage;
                return this.filteredCharacters.slice(start, start + this.charactersPerPage);
            },

            // Counts for the rating options ignore the rating filter itself
            ratingCounts() {
                const pool = this.baseCharacters.filter(character => this.matchesTags(character));
                const nsfw = pool.filter(character => character.is_nsfw).length;
                return { sfw: pool.length - nsfw, nsfw };
            },

            /**
             * Filter panel content: every category with the tags present in the
             * current result set, counted across the WHOLE catalog (not just the page).
             */
            availableCategories() {
                const counts = new Map(); // categoryKey -> Map(tagKey -> count)
                for (const character of this.filteredCharacters) {
                    for (const [rawKey, value] of Object.entries(character.categories || {})) {
                        const key = categoryKey(rawKey);
                        if (key === 'rating' || !isFilterCategory(rawKey)) continue;
                        const tags = Array.isArray(value) ? value : [value];
                        const categoryCounts = counts.get(key) || new Map();
                        for (const tag of tags) {
                            if (typeof tag !== 'string' || !tag) continue;
                            categoryCounts.set(tag, (categoryCounts.get(tag) || 0) + 1);
                        }
                        counts.set(key, categoryCounts);
                    }
                }

                const known = new Map(this.categories.map(category => [category.key, category]));
                const ordered = [
                    ...this.categories.map(category => category.key),
                    ...[...counts.keys()].filter(key => !known.has(key)).sort()
                ];

                return ordered
                    .filter(key => key !== 'rating')
                    .map(key => {
                        const meta = known.get(key);
                        if (meta?.nsfwOnly && !this.showNsfwTags) return null;

                        const categoryCounts = counts.get(key) || new Map();
                        const selected = this.selectedTags[key] || [];
                        const toTag = tagKey => ({
                            key: tagKey,
                            label: meta?.labels.get(tagKey) || capitalizeWords(tagKey),
                            count: categoryCounts.get(tagKey) || 0,
                            nsfw: !!meta?.nsfwTags.has(tagKey)
                        });

                        // Selected tags stay visible so they can be unchecked
                        const tagKeys = new Set([...categoryCounts.keys(), ...selected]);
                        const tags = [...tagKeys].map(toTag).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
                        const general = tags.filter(tag => !tag.nsfw);
                        const nsfw = this.showNsfwTags ? tags.filter(tag => tag.nsfw) : [];
                        if (!general.length && !nsfw.length) return null;

                        return {
                            key,
                            name: meta?.name || capitalizeWords(key),
                            selectedCount: selected.length,
                            general,
                            nsfw
                        };
                    })
                    .filter(Boolean);
            },

            // Tags picked in the filter panel, shown as a badge on its button
            selectedTagCount() {
                return Object.values(this.selectedTags).reduce((total, tags) => total + tags.length, 0);
            },

            hasActiveFilters() {
                return !!this.searchText
                    || this.selectedRatings.length !== 1 || this.selectedRatings[0] !== 'sfw'
                    || Object.values(this.selectedTags).some(tags => tags.length > 0);
            },

            /* ------------------------------ Pagination ----------------------------- */
            displayedPages() {
                if (this.totalPages <= 7) {
                    return Array.from({ length: this.totalPages }, (_, i) => i + 1);
                }
                let startPage = Math.max(2, this.currentPage - 2);
                let endPage = Math.min(this.totalPages - 1, this.currentPage + 2);
                if (startPage <= 2) endPage = Math.min(6, this.totalPages - 1);
                if (endPage >= this.totalPages - 1) startPage = Math.max(2, this.totalPages - 5);
                return Array.from({ length: endPage - startPage + 1 }, (_, i) => startPage + i);
            },
            showFirstAndLast() {
                return this.totalPages > 7;
            },
            showLeftEllipsis() {
                return this.totalPages > 7 && this.displayedPages[0] > 2;
            },
            showRightEllipsis() {
                return this.totalPages > 7 && this.displayedPages[this.displayedPages.length - 1] < this.totalPages - 1;
            }
        },
        watch: {
            // Any filter change goes back to the first page
            searchText() { this.resetPage(); },
            selectedRatings: { handler() { this.resetPage(); }, deep: true },
            selectedTags: { handler() { this.resetPage(); }, deep: true },
            sortBy() { this.resetPage(); },

            searchInput(value) {
                clearTimeout(this.searchTimer);
                this.searchTimer = setTimeout(() => { this.searchText = value; }, 250);
            },

            totalPages(total) {
                if (this.currentPage > total) this.currentPage = total;
            },

            currentPage() { this.syncUrl(); },

            // Keeps the first visible card on screen when the page size changes
            charactersPerPage(perPage, previous) {
                if (this.loading) return; // a page restored from the URL stays as it is
                const firstIndex = (this.currentPage - 1) * previous;
                this.currentPage = Math.floor(firstIndex / perPage) + 1;
            },

            // Re-check once the session is known (login, logout, profile loaded)
            nsfwMode: { handler() { this.refreshNsfwToken(); } },
            'stUser.userIsLoggedIn'(loggedIn) {
                if (loggedIn) this.loadFavorites();
                else this.favoriteIds = new Set();
            },

            charactersToDisplay() {
                this.loadVisibleNsfwImages();
            },

            // Logging in unlocks the full catalog (NSFW descriptions, images, links)
            nsfwToken(token, previous) {
                if (token && !previous && !this.loading) this.loadData(true);
                this.loadVisibleNsfwImages();
            }
        },
        methods: {
            /* --------------------------------- Data -------------------------------- */
            async loadData(force = false) {
                this.loading = true;
                this.loadError = null;

                // Show a hint if loading takes a while
                const slowToast = setTimeout(() => ToastUtils.showToast('Loading data, please wait...', 'Info', 'info'), 2000);

                try {
                    const [characters, categories] = await Promise.all([
                        loadCatalog({ force }),
                        loadCategories().catch(error => {
                            console.error('Failed to load categories:', error);
                            return [];
                        })
                    ]);
                    this.characters = characters;
                    this.categories = categories;
                } catch (error) {
                    console.error('Failed to load characters:', error);
                    this.loadError = error.message || String(error);
                    ToastUtils.showToast('Failed to load characters.', 'Error', 'error');
                } finally {
                    clearTimeout(slowToast);
                    this.loading = false;
                }
            },

            async loadFavorites() {
                this.favoriteIds = await loadFavoriteIds();
            },

            async refreshNsfwToken() {
                this.nsfwToken = this.nsfwMode === 'locked' ? null : await getNsfwToken();
            },

            // NSFW images are fetched with the token in a header (no shareable URL)
            loadVisibleNsfwImages() {
                if (!this.nsfwToken) return;
                for (const character of this.charactersToDisplay) {
                    const path = character.image_path;
                    if (!path || !isNsfwContent(character) || path in this.nsfwImages) continue;
                    this.nsfwImages = { ...this.nsfwImages, [path]: null };
                    loadProtectedImage(character, this.nsfwToken).then(url => {
                        this.nsfwImages = { ...this.nsfwImages, [path]: url };
                    });
                }
            },

            /* ------------------------------- Filters ------------------------------- */
            matchesRating(character) {
                return character.is_nsfw
                    ? this.selectedRatings.includes('nsfw')
                    : this.selectedRatings.includes('sfw');
            },

            // AND across every selected tag
            matchesTags(character) {
                const characterTags = this.characterTagsByCategory(character);
                return Object.entries(this.selectedTags).every(([key, tags]) =>
                    tags.every(tag => characterTags.get(key)?.has(tag))
                );
            },

            characterTagsByCategory(character) {
                if (character._tagIndex) return character._tagIndex;
                const index = new Map();
                for (const [rawKey, value] of Object.entries(character.categories || {})) {
                    const key = categoryKey(rawKey);
                    const set = index.get(key) || new Set();
                    (Array.isArray(value) ? value : [value]).forEach(tag => typeof tag === 'string' && set.add(tag));
                    index.set(key, set);
                }
                // Non-reactive cache on the (computed) object
                Object.defineProperty(character, '_tagIndex', { value: index, enumerable: false });
                return index;
            },

            toggleRating(rating, checked) {
                const ratings = new Set(this.selectedRatings);
                checked ? ratings.add(rating) : ratings.delete(rating);
                // Never leave the gallery with no rating at all
                this.selectedRatings = ratings.size ? [...ratings] : ['sfw'];

                // Drop NSFW tag selections when NSFW is turned off
                if (!this.selectedRatings.includes('nsfw')) {
                    const nsfwOnly = new Set(this.categories.filter(c => c.nsfwOnly).map(c => c.key));
                    const cleaned = {};
                    for (const [key, tags] of Object.entries(this.selectedTags)) {
                        const meta = this.categories.find(c => c.key === key);
                        if (nsfwOnly.has(key)) continue;
                        cleaned[key] = tags.filter(tag => !meta?.nsfwTags.has(tag));
                    }
                    this.selectedTags = cleaned;
                }
            },

            isTagSelected(category, tag) {
                return (this.selectedTags[category] || []).includes(tag);
            },

            toggleTag(category, tag, checked) {
                const current = new Set(this.selectedTags[category] || []);
                checked ? current.add(tag) : current.delete(tag);
                this.selectedTags = { ...this.selectedTags, [category]: [...current] };
            },

            // Drops tags restored from the URL that no character (or the current rating) has
            pruneSelectedTags() {
                const known = new Map(); // categoryKey -> Set(tagKey)
                for (const character of this.characters) {
                    for (const [rawKey, value] of Object.entries(character.categories || {})) {
                        const key = categoryKey(rawKey);
                        const set = known.get(key) || new Set();
                        (Array.isArray(value) ? value : [value]).forEach(tag => typeof tag === 'string' && set.add(tag));
                        known.set(key, set);
                    }
                }

                const showNsfw = this.showNsfwTags;
                let changed = false;
                const pruned = {};
                for (const [key, tags] of Object.entries(this.selectedTags)) {
                    const meta = this.categories.find(c => c.key === key);
                    const kept = tags.filter(tag => known.get(key)?.has(tag)
                        && (showNsfw || (!meta?.nsfwOnly && !meta?.nsfwTags.has(tag))));
                    if (kept.length !== tags.length) changed = true;
                    if (kept.length) pruned[key] = kept;
                }
                if (changed) this.selectedTags = pruned;
            },

            clearFilters() {
                this.searchInput = '';
                this.searchText = '';
                this.selectedRatings = ['sfw'];
                this.selectedTags = {};
            },

            /* ------------------------------ Pagination ----------------------------- */
            resetPage() {
                this.currentPage = 1;
                this.syncUrl();
            },

            goToPage(page) {
                if (page < 1 || page > this.totalPages || page === this.currentPage) return;
                this.currentPage = page;
                window.scrollTo({ top: 0, behavior: 'smooth' });
            },

            syncUrl() {
                const query = new URLSearchParams();
                query.set('page', this.currentPage);
                if (this.onlyFavorites) query.set('favorites', 'true');
                if (this.searchText) query.set('q', this.searchText);
                if (this.sortBy !== DEFAULT_SORT) query.set('sort', this.sortBy);
                if (this.selectedRatings.length !== 1 || this.selectedRatings[0] !== 'sfw') {
                    query.set('rating', this.selectedRatings.join(','));
                }
                for (const [key, tags] of Object.entries(this.selectedTags)) {
                    tags.forEach(tag => query.append('tag', `${key}:${tag}`));
                }
                window.history.replaceState({}, '', `${window.location.pathname}?${query}`);
            },

            /* --------------------------------- NSFW -------------------------------- */
            isNsfwContent,

            imageUrl(character) {
                return isNsfwContent(character) ? this.nsfwImages[character.image_path] || null : imageUrlFor(character);
            },

            isBlurred(character) {
                return isNsfwContent(character) && this.nsfwMode === 'blurred' && !this.revealedIds.has(character.id);
            },

            isLocked(character) {
                return isNsfwContent(character) && !this.imageUrl(character);
            },

            // NSFW content of logged-out visitors: every action asks for login
            needsLogin(character) {
                return isNsfwContent(character) && this.nsfwMode === 'locked';
            },

            handleImageClick(character) {
                if (this.needsLogin(character)) {
                    this.openLogin();
                } else if (this.isBlurred(character)) {
                    this.revealedIds = new Set([...this.revealedIds, character.id]);
                } else {
                    this.openCharacterPage(character);
                }
            },

            openLogin() {
                const modal = document.getElementById('loginModal');
                if (modal) bootstrap.Modal.getOrCreateInstance(modal).show();
            },

            /* ------------------------------ Card actions --------------------------- */
            decodeText(text) {
                try {
                    return decodeURIComponent(escape(text));
                } catch {
                    return text;
                }
            },

            // Cards show copies (with is_favorited); counters must change on the reactive original
            sourceOf(character) {
                return this.characters.find(item => item.id === character.id) || character;
            },

            openCharacterPage(character) {
                window.location.href = `character-details.html?uuid=${character.id}`;
            },

            chat(character) {
                if (this.needsLogin(character)) return this.openLogin();
                if (!character.share_url) return;
                trackClick(this.sourceOf(character), 'chat', this.stUser.userData?.id);
                this.openChat(character.share_url);
            },

            async download(character) {
                if (this.needsLogin(character)) return this.openLogin();
                try {
                    if (!character.download_path) return;
                    await downloadRepoFile(character.download_path, this.nsfwToken);
                    trackClick(this.sourceOf(character), 'download', this.stUser.userData?.id);
                } catch (error) {
                    console.error('Download failed:', error);
                    ToastUtils.showToast('Download failed.', 'Error', 'error');
                }
            },

            openChat(link) {
                if (!link) return;
                // Inside the Perchance iframe, let the parent page open the chat
                if (window.self !== window.top) {
                    window.parent.postMessage({ link }, '*');
                    return;
                }
                window.open(link, '_blank');
            },

            async toggleFavorite(characterId) {
                const userId = this.stUser.userData?.id;
                if (!userId) {
                    ToastUtils.showToast('To favorite a character, you must be logged in.', 'Please sign in!', 'info');
                    return;
                }

                try {
                    const result = await toggleFavorite(userId, characterId);
                    const favorites = new Set(this.favoriteIds);
                    const character = this.characters.find(item => item.id === characterId);

                    if (result.action === 'removed') {
                        favorites.delete(characterId);
                        if (character) character.favorites_count = Math.max(0, (character.favorites_count || 0) - 1);
                    } else {
                        favorites.add(characterId);
                        if (character) character.favorites_count = (character.favorites_count || 0) + 1;
                    }
                    this.favoriteIds = favorites;
                    if (result.message) ToastUtils.showToast(result.message, 'Success', 'success');
                } catch (error) {
                    console.error('Error toggling favorite:', error);
                    ToastUtils.showToast('Failed to update favorites.', 'Error', 'error');
                }
            },

            // Column count of the rendered grid (auto-fill, so it depends on the width)
            measureGrid() {
                const grid = this.$refs.grid;
                if (!grid) return;
                const columns = getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length;
                if (columns && columns !== this.gridColumns) this.gridColumns = columns;
            },

            restoreScrollPosition() {
                const [navigation] = performance.getEntriesByType('navigation');
                if (navigation?.type !== 'back_forward') return;
                const scrollY = sessionStorage.getItem('scrollY');
                if (scrollY !== null) setTimeout(() => window.scrollTo(0, parseInt(scrollY, 10)), 100);
            }
        },
        async created() {
            piniaTheme().initTheme();
            this.syncUrl();
        },
        async mounted() {
            const filterPanel = document.getElementById('filterPanel');
            filterPanel.addEventListener('show.bs.offcanvas', () => {
                this.isFilterPanelOpen = true;
                document.body.classList.add('offcanvas-open');
            });
            filterPanel.addEventListener('hide.bs.offcanvas', () => {
                this.isFilterPanelOpen = false;
                document.body.classList.remove('offcanvas-open');
            });

            // The page size follows the grid width (window, filter panel)
            this.measureGrid();
            this.gridObserver = new ResizeObserver(() => this.measureGrid());
            this.gridObserver.observe(document.querySelector('.page-main'));

            // Session, catalog and favorites load in parallel
            const userReady = this.stUser.getUser();
            await this.loadData();
            await userReady;
            // Restored from the URL: NSFW may be hidden for this user, and tags must exist
            if (!this.nsfwAllowed && this.selectedRatings.includes('nsfw')) this.toggleRating('nsfw', false);
            if (!this.loadError) this.pruneSelectedTags();
            // The totalPages watcher misses a page from the URL when the filtered count stays at one page
            if (this.currentPage > this.totalPages) this.currentPage = this.totalPages;
            if (this.stUser.userIsLoggedIn) this.loadFavorites();
            this.refreshNsfwToken();

            this.restoreScrollPosition();
        }
    });
});
