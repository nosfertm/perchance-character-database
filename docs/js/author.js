import { piniaUser, piniaTheme, piniaSiteConfig } from './store.js';
import { supabase } from './supabase.js';
import { ToastUtils } from './utils.js';
import LoginModalComponent from '../components/modal-login.js';
import {
    loadCatalog, loadFavoriteIds, toggleFavorite, nsfwMode, getNsfwToken, imageUrlFor,
    isNsfwContent, loadProtectedImage, downloadRepoFile
} from './catalog.js';

document.addEventListener('DOMContentLoaded', async () => {
    const { createApp } = Vue;
    const pinia = Pinia.createPinia();

    async function loadTemplate(url) {
        const response = await fetch(url);
        return await response.text();
    }

    const [navbarTemplate, footerTemplate, modalLoginTemplate] = await Promise.all([
        loadTemplate('components/navbar.html'),
        loadTemplate('components/footer.html'),
        loadTemplate('components/modal-login.html')
    ]);

    const app = createApp({
        setup() {
            return {
                stTheme: piniaTheme(),
                stSite: piniaSiteConfig(),
                stUser: piniaUser()
            }
        },
        data() {
            return {
                author_id: new URLSearchParams(window.location.search).get('id'),
                author_data: null,
                allCharacters: [],
                favoriteIds: new Set(),
                nsfwToken: null,
                nsfwImages: {},         // image_path -> object URL
                revealedIds: new Set(),
                maxLength: 250, // Set max characters before truncation
                showFullBio: false,
            };
        },
        computed: {
            nsfwMode() {
                return nsfwMode(this.stUser.userData, this.stUser.userIsLoggedIn);
            },

            // Author's characters, hiding NSFW for users who chose "Hide" in the settings
            characters() {
                const hideNsfw = this.stUser.userIsLoggedIn && this.stUser.userData?.show_nsfw === false;
                return this.allCharacters
                    .filter(character => !(hideNsfw && character.is_nsfw))
                    .map(character => ({ ...character, is_favorited: this.favoriteIds.has(character.id) }));
            },

            truncatedBio() {
                const bio = this.author_data?.bio || '';
                return bio.length > this.maxLength ? bio.substring(0, this.maxLength) + '...' : bio;
            },

            needsTruncation() {
                return (this.author_data?.bio || '').length > this.maxLength;
            },

            isProfileOwner() {
                return !!this.author_data?.id && this.author_data.id === this.stUser.userData?.id;
            }
        },
        methods: {
            // Profiles only exist for site users (UUID ids); scraped authors only have characters
            async getAuthorData(authorID) {
                if (!/^[0-9a-fA-F-]{36}$/.test(authorID)) return;

                const { data, error } = await supabase
                    .from('user_profiles')
                    // Visitors may only read these columns (column-level grant)
                    .select('id, nickname, bio, avatar_url, public_profile, enable_giscus')
                    .eq('id', authorID)
                    .maybeSingle();

                if (error) {
                    console.error('Error fetching profile:', error);
                    return;
                }
                this.author_data = data;
            },

            // Author's characters come from the cached catalog (no Supabase request)
            async getAuthorCharacters(authorID, force = false) {
                try {
                    const catalog = await loadCatalog({ force });
                    this.allCharacters = catalog
                        .filter(character => character.author_id === authorID)
                        .sort((a, b) => (b.trend_score || 0) - (a.trend_score || 0));
                } catch (error) {
                    console.error("Failed to fetch author's characters:", error);
                    ToastUtils.showToast("Failed to load the author's characters.", 'Error', 'error');
                }
            },

            decodeText(text) {
                try {
                    return decodeURIComponent(escape(text));
                } catch {
                    return text;
                }
            },

            /* ---------------------------------- NSFW --------------------------------- */
            isNsfwContent,

            imageUrl(character) {
                return isNsfwContent(character) ? this.nsfwImages[character.image_path] || null : imageUrlFor(character);
            },

            // NSFW images are fetched with the token in a header (no shareable URL)
            loadNsfwImages() {
                if (!this.nsfwToken) return;
                for (const character of this.allCharacters) {
                    const path = character.image_path;
                    if (!path || !isNsfwContent(character) || path in this.nsfwImages) continue;
                    this.nsfwImages = { ...this.nsfwImages, [path]: null };
                    loadProtectedImage(character, this.nsfwToken).then(url => {
                        this.nsfwImages = { ...this.nsfwImages, [path]: url };
                    });
                }
            },

            isBlurred(character) {
                return isNsfwContent(character) && this.nsfwMode === 'blurred' && !this.revealedIds.has(character.id);
            },

            // NSFW content of logged-out visitors: every action asks for login
            needsLogin(character) {
                return isNsfwContent(character) && this.nsfwMode === 'locked';
            },

            openLogin() {
                const modal = document.getElementById('loginModal');
                if (modal) bootstrap.Modal.getOrCreateInstance(modal).show();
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

            /* ------------------------------ Card actions ----------------------------- */
            openCharacterPage(character) {
                window.location.href = `character-details.html?uuid=${character.id}`;
            },

            chat(character) {
                if (this.needsLogin(character)) return this.openLogin();
                this.openChat(character.share_url);
            },

            async download(character) {
                if (this.needsLogin(character)) return this.openLogin();
                try {
                    await downloadRepoFile(character.download_path, this.nsfwToken);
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
                    const character = this.allCharacters.find(item => item.id === characterId);
                    const added = result.action !== 'removed';

                    added ? favorites.add(characterId) : favorites.delete(characterId);
                    if (character) character.favorites_count = Math.max(0, (character.favorites_count || 0) + (added ? 1 : -1));
                    this.favoriteIds = favorites;
                    if (result.message) ToastUtils.showToast(result.message, 'Success', 'success');
                } catch (error) {
                    console.error('Error toggling favorite:', error);
                    ToastUtils.showToast('Failed to update favorites.', 'Error', 'error');
                }
            },
        },
        created() {
            piniaTheme().initTheme();
        },
        async mounted() {
            if (!this.author_id) return;

            await Promise.all([
                this.stUser.getUser(),
                this.getAuthorCharacters(this.author_id),
                this.getAuthorData(this.author_id)
            ]);

            this.nsfwToken = this.nsfwMode === 'locked' ? null : await getNsfwToken();

            // The public catalog has no NSFW content; reload the full variant once logged in
            if (this.nsfwToken && this.allCharacters.some(character => character.content_locked)) {
                await this.getAuthorCharacters(this.author_id, true);
            }
            this.loadNsfwImages();

            if (this.stUser.userIsLoggedIn) this.favoriteIds = await loadFavoriteIds();
        }
    });

    /* --------------------------- Register components -------------------------- */
    app.component('navbar-component', {
        template: navbarTemplate,
        setup() {
            return { stTheme: piniaTheme(), stSite: piniaSiteConfig(), stUser: piniaUser() };
        }
    });

    app.component('footer-component', {
        template: footerTemplate
    });

    app.component('login-modal-component', {
        template: modalLoginTemplate,
        setup() {
            return { stTheme: piniaTheme(), stSite: piniaSiteConfig(), stUser: piniaUser() };
        },
        ...LoginModalComponent
    });

    app.use(pinia);
    app.mount('#app');
});
