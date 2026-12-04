import { piniaUser, piniaTheme, piniaSiteConfig } from './store.js';
import { ToastUtils } from './utils.js';
import LoginModalComponent from '../components/modal-login.js';
import {
    loadCatalog, loadFavoriteIds, toggleFavorite, nsfwMode, getNsfwToken, imageUrlFor,
    isNsfwContent, loadProtectedImage, fetchRepoFile, downloadRepoFile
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
                loadingPage: true,
                characterID: null,
                characterData: null,
                otherCharacters: [],
                charConfig: null,
                loadingConfig: false,
                activeTab: 'features',
                isModalOpen: false,
                nsfwToken: null,
                nsfwImages: {},         // image_path -> object URL
                revealed: false,
            };
        },
        computed: {
            nsfwMode() {
                return nsfwMode(this.stUser.userData, this.stUser.userIsLoggedIn);
            },
            imageSrc() {
                return this.imageUrl(this.characterData);
            },
            // NSFW content (image, description, prompt files, links) requires login
            contentLocked() {
                return isNsfwContent(this.characterData) && this.nsfwMode === 'locked';
            },
            imageLocked() {
                return isNsfwContent(this.characterData) && !this.imageSrc;
            },
            imageBlurred() {
                return isNsfwContent(this.characterData) && this.nsfwMode === 'blurred' && !this.revealed;
            },
            /**
            * Checks if current content is in JSON format
            * 
            * @returns {boolean} - True if content is JSON
            */
            isJsonContent() {
                return this.isValidJson(this.charConfig);
            },

            /**
             * Formats JSON content for prettier display
             * 
             * @returns {string} - Pretty-printed JSON string
             */
            prettyJson() {
                if (!this.isJsonContent) return '';
                return JSON.stringify(this.charConfig, null, 2);
            },

            /**
             * Parses JSON content for display in chat format
             * 
             * @returns {Array} - Array of message objects
             */
            parsedJsonContent() {
                if (!this.isJsonContent) return [];

                // Se for uma string, tenta converter para objeto
                if (typeof this.charConfig === 'string') {
                    try {
                        return JSON.parse(this.charConfig);
                    } catch (e) {
                        return [];
                    }
                }

                // Se já for um objeto (provavelmente array)
                return this.charConfig;
            },

            /**
             * Gets configuration for the active tab
             * 
             * @returns {Object} - Active tab configuration
             */
            activeTabConfig() {
                return this.featureTabs.find(tab => tab.key === this.activeTab) || {};
            },

            /**
             * Gets available tabs based on the current character data
             * 
             * @returns {Object} - Available tabs configuration
             */
            availableTabs() {
                return this.featureTabs.filter(tab => tab.show) || [];
            },

            /**
             * Filters out unwanted categories from character data
             * 
             * @returns {Object} - Filtered categories 
             */
            filteredCategories() {
                if (!this.characterData?.categories) return {};

                // Filter out categories that start with "features_"
                return Object.fromEntries(
                    Object.entries(this.characterData.categories)
                        .filter(([key]) => !key.startsWith("features_"))
                );
            },

            /**
             * Computes the available feature tabs based on character data.
             * Tabs are dynamically shown/hidden depending on whether the corresponding
             * feature exists in characterData.
             * 
             * @returns {Array} List of feature tabs with visibility and data sources.
             */
            featureTabs() {
                if (!this.characterData?.categories) return [];

                // Normalize keys to lowercase
                const normalizedCategories = Object.keys(this.characterData.categories).reduce((acc, key) => {
                    acc[key.toLowerCase()] = this.characterData.categories[key];
                    return acc;
                }, {});

                return [
                    { key: 'features', label: 'Features', fetch: false, show: true },
                    { key: 'categories', label: 'Categories', fetch: false, show: !!this.characterData?.categories },
                    { key: 'prompt', label: 'Prompt', fetch: true, show: !!normalizedCategories['features_roleinstruction'], file: "src/roleInstruction.txt", outputFormat: "plaintext" },
                    { key: 'reminder', label: 'Reminder', fetch: true, show: !!normalizedCategories['features_remindermessage'], file: "src/reminderMessage.txt", outputFormat: "plaintext" },
                    { key: 'initialMessages', label: 'Initial Messages', fetch: true, show: !!normalizedCategories['features_initialmessages'], file: "src/initialMessages.json", outputFormat: "json" },
                    { key: 'loreBookUrls', label: 'Lorebooks', fetch: true, show: !!normalizedCategories['features_lorebooks'], file: "src/loreBookUrls.json", outputFormat: "json" },
                    { key: 'scene', label: 'Scene', fetch: true, show: !!normalizedCategories['features_scene'], file: "src/scene.json", outputFormat: "json" },
                    {
                        key: 'systemCharacter', label: 'System Character', fetch: true, show: !!(
                            normalizedCategories['features_systemharacter'] &&
                            (
                                normalizedCategories['features_systemharacter'].avatar?.url ||
                                normalizedCategories['features_systemharacter'].roleInstruction ||
                                normalizedCategories['features_systemharacter'].name
                            )
                        ), file: "src/systemCharacter.json", outputFormat: "json"
                    },
                    {
                        key: 'userCharacter', label: 'User Character', fetch: true, show: !!(
                            normalizedCategories['features_usercharacter'] &&
                            (
                                normalizedCategories['features_usercharacter'].avatar?.url ||
                                normalizedCategories['features_usercharacter'].roleInstruction ||
                                normalizedCategories['features_usercharacter'].name
                            )
                        ), file: "src/userCharacter.json", outputFormat: "json"
                    },
                ].filter(tab => tab.show);
            }





        },
        methods: {
            /**
             * Loads the character from the shared catalog (cached, no Supabase request)
             */
            async loadCharacter(force = false) {
                const uuid = new URLSearchParams(window.location.search).get('uuid');
                if (!uuid) {
                    window.location.href = 'acc-characters.html';
                    return;
                }
                this.characterID = uuid;

                try {
                    const catalog = await loadCatalog({ force });
                    let character = catalog.find(item => item.id === uuid);

                    // Maybe added after our cached copy: re-validate once
                    if (!character) {
                        character = (await loadCatalog({ force: true })).find(item => item.id === uuid);
                    }
                    if (!character) {
                        ToastUtils.showToast('Character not found.', 'Error', 'error');
                        return;
                    }

                    this.characterData = { ...character, is_favorited: false };
                    document.title = `${character.name} - Perchance DB`;

                    // More by the same author, most popular first
                    this.otherCharacters = catalog
                        .filter(item => item.author_id === character.author_id && item.id !== character.id)
                        .sort((a, b) => (b.trend_score || 0) - (a.trend_score || 0))
                        .slice(0, 3);
                } catch (error) {
                    console.error('Error loading character:', error);
                    ToastUtils.showToast('Failed to fetch character details.', 'Error', 'error');
                } finally {
                    this.loadingPage = false;
                }
            },

            async loadUserState() {
                this.nsfwToken = this.nsfwMode === 'locked' ? null : await getNsfwToken();

                // The public catalog has no NSFW content; reload the full variant once logged in
                if (this.nsfwToken && this.characterData?.content_locked) await this.loadCharacter(true);
                this.loadNsfwImages();
                if (this.characterData && this.stUser.userIsLoggedIn) {
                    const favorites = await loadFavoriteIds();
                    this.characterData.is_favorited = favorites.has(this.characterData.id);
                }
            },

            /* -------------------------------------------------------------------------- */
            /*                         CHARACTER CARD INTERACTION                         */
            /* -------------------------------------------------------------------------- */

            isNsfwContent,

            imageUrl(character) {
                if (!character) return null;
                return isNsfwContent(character) ? this.nsfwImages[character.image_path] || null : imageUrlFor(character);
            },

            // NSFW images are fetched with the token in a header (no shareable URL)
            loadNsfwImages() {
                if (!this.nsfwToken) return;
                for (const character of [this.characterData, ...this.otherCharacters]) {
                    const path = character?.image_path;
                    if (!path || !isNsfwContent(character) || path in this.nsfwImages) continue;
                    this.nsfwImages = { ...this.nsfwImages, [path]: null };
                    loadProtectedImage(character, this.nsfwToken).then(url => {
                        this.nsfwImages = { ...this.nsfwImages, [path]: url };
                    });
                }
            },

            openLogin() {
                const modal = document.getElementById('loginModal');
                if (modal) bootstrap.Modal.getOrCreateInstance(modal).show();
            },

            openImageModal() {
                if (this.imageLocked) {
                    this.openLogin();
                } else if (this.imageBlurred) {
                    this.revealed = true;
                } else {
                    this.isModalOpen = true;
                }
            },

            chat() {
                if (this.contentLocked) return this.openLogin();
                this.openChat(this.characterData?.share_url);
            },

            async download() {
                if (this.contentLocked) return this.openLogin();
                try {
                    await downloadRepoFile(this.characterData?.download_path, this.nsfwToken);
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

            async toggleFavorite() {
                const userId = this.stUser.userData?.id;
                if (!userId) {
                    ToastUtils.showToast('To favorite a character, you must be logged in.', 'Please sign in!', 'info');
                    return;
                }

                try {
                    const result = await toggleFavorite(userId, this.characterData.id);
                    const added = result.action !== 'removed';
                    this.characterData.is_favorited = added;
                    this.characterData.favorites_count = Math.max(0, (this.characterData.favorites_count || 0) + (added ? 1 : -1));
                    if (result.message) ToastUtils.showToast(result.message, 'Success', 'success');
                } catch (error) {
                    console.error('Error toggling favorite:', error);
                    ToastUtils.showToast('Failed to update favorites.', 'Error', 'error');
                }
            },

            /* -------------------------------------------------------------------------- */
            /*                                   DETAILS                                  */
            /* -------------------------------------------------------------------------- */

            /**
            * Fetches character data for the selected tab
            * 
            * @param {string} tab - The tab key to fetch data for
            * @returns {Promise<void>}
            */
            async getCharData(tab = null) {

                // Find the current tab's information
                const tabInfo = this.featureTabs.find(t => t.key === tab);

                // If the tab does not require fetching or is not found, return early
                if (!tabInfo || !tabInfo.fetch) {
                    this.activeTab = tab;
                    return;
                }

                // NSFW prompt files require login; the tab shows a login prompt instead
                if (this.contentLocked) {
                    this.charConfig = null;
                    this.activeTab = tab;
                    return;
                }

                // Ensure `download_path` is defined
                const path = this.characterData?.download_path;
                if (!path) {
                    console.error("Error: download_path is not defined.");
                    return;
                }

                // Construct the full file path
                const dir = path.substring(0, path.lastIndexOf("/"));
                const fileDir = `${dir}/${tabInfo.file}`;

                // Control fetch status
                let fetching

                try {
                    // Set fetching state to true
                    fetching = true;

                    // Create a timer to check if 200ms has elapsed
                    setTimeout(() => {
                        // If we're still fetching after 200ms, show the loading spinner
                        if (fetching) {
                            this.loadingConfig = true;
                        }
                    }, 200);

                    // Fetch file content (NSFW files need the content token)
                    const text = await fetchRepoFile(fileDir, isNsfwContent(this.characterData) ? this.nsfwToken : null);

                    // Process response based on output format
                    const data = tabInfo.outputFormat === "decodeBase64" ? atob(text) : text;

                    // Update charConfig with fetched data
                    this.charConfig = data;

                } catch (error) {
                    console.error("Error fetching file:", error);
                    // Clear data in case of error
                    this.charConfig = `Error fetching file: ${fileDir}.\n\nPlease, open a issue reporting this on our github repository.`;
                } finally {
                    // Fetch is complete, set fetching to false
                    fetching = false;

                    // Always set loadingConfig to false when done
                    this.loadingConfig = false;

                    // Update the active tab
                    this.activeTab = tab;

                }

            },

            /**
             * Formats message content to preserve line breaks and special formatting
             * 
             * @param {string} content - The raw message content
             * @returns {string} - Formatted HTML content
             */
            formatMessageContent(content) {
                if (!content) return '';

                // Preserva o HTML existente, mas também garante que quebras de linha funcionem
                // e que caracteres especiais sejam exibidos corretamente
                const formattedContent = content
                    // Preserva quebras de linha que não estão dentro de tags HTML
                    .replace(/(?<=>|^)([^<]+)(?=<|$)/g, (match) => {
                        return match.replace(/\n/g, '<br>');
                    });

                return formattedContent;
            },

            /**
             * Determines if the content is valid JSON
             * 
             * @param {any} content - Content to check
             * @returns {boolean} - True if content is valid JSON
             */
            isValidJson(content) {
                if (!content) return false;
                try {
                    if (typeof content === 'object') return true;
                    JSON.parse(content);
                    return true;
                } catch (e) {
                    return false;
                }
            },

            /* -------------------------------------------------------------------------- */
            /*                                 APPEARANCE                                 */
            /* -------------------------------------------------------------------------- */
            getMessageBadgeClass(value) {
                switch (value) {
                    case 'tiny':
                        return 'custom-bar-tiny';
                    case 'small':
                        return 'custom-bar-small';
                    case 'medium':
                        return 'custom-bar-medium';
                    case 'large':
                        return 'custom-bar-large';
                    case 'huge':
                        return 'custom-bar-huge';
                    default:
                        return 'custom-bar-default';
                }
            },
            getMessageProgressBarClass(value) {
                if (Array.isArray(value) && value.length > 0) {
                    value = value[0]; // Get the first element if it's an array
                }
                switch (value) {
                    case 'tiny':
                        return 'custom-bar-tiny';
                    case 'small':
                        return 'custom-bar-small';
                    case 'medium':
                        return 'custom-bar-medium';
                    case 'large':
                        return 'custom-bar-large';
                    case 'huge':
                        return 'custom-bar-huge';
                    default:
                        return 'custom-bar-default';
                }
            },
            getMessageProgressBarWidth(value) {
                if (Array.isArray(value) && value.length > 0) {
                    value = value[0]; // Get the first element if it's an array
                }
                switch (value) {
                    case 'tiny':
                        return '20%';
                    case 'small':
                        return '40%';
                    case 'medium':
                        return '60%';
                    case 'large':
                        return '80%';
                    case 'huge':
                        return '100%';
                    default:
                        return '0%';
                }
            },
            extractFromArray(value) {
                if (Array.isArray(value) && value.length > 0) {
                    return value[0]; // Get the first element if it's an array
                }
                return value; // Return as is if not an array or empty
            }
        },
        async created() {
            piniaTheme().initTheme();
        },
        async mounted() {
            // Character (from the cached catalog) and session load in parallel
            await Promise.all([this.loadCharacter(), this.stUser.getUser()]);
            this.loadUserState();

            this.$nextTick(() => {
                document.querySelectorAll('[data-bs-toggle="tooltip"]')
                    .forEach(el => new bootstrap.Tooltip(el));
            });
        },
        beforeUnmount() {
            const tooltipTriggerList = document.querySelectorAll('[data-bs-toggle="tooltip"]')
            tooltipTriggerList.forEach(el => {
                const tooltip = bootstrap.Tooltip.getInstance(el)
                if (tooltip) {
                    tooltip.dispose()
                }
            })
        }
    });

    /* --------------------------- Register components -------------------------- */

    // Register the navbar component
    app.component('navbar-component', {
        template: navbarTemplate,
        setup() {
            return {
                stTheme: piniaTheme(),
                stSite: piniaSiteConfig(),
                stUser: piniaUser()
            }
        }
    });

    // Register the footer component
    app.component('footer-component', {
        template: footerTemplate
    });

    // Register the login modal component
    app.component('login-modal-component', {
        // Use the HTML template
        template: modalLoginTemplate,
        setup() {
            return {
                stTheme: piniaTheme(),
                stSite: piniaSiteConfig(),
                stUser: piniaUser()
            }
        },
        // Spread all properties from the imported component
        ...LoginModalComponent
    });

    /* -------------------------------- Mount APP ------------------------------- */
    app.use(pinia);

    // Mount app at #app
    app.mount('#app');
});