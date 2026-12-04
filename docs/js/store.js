import { DatabaseService } from './supabase.js';
import { clearSessionCache } from './catalog.js';

// General Site configuration
export const piniaSiteConfig = Pinia.defineStore('configManager', {

    state: () => ({
        // GitHub repository information
        repo: {
            owner: 'nosfertm',
            name: 'perchance-character-database',
            branch: 'main',
        },

        giscus: {
            repoId: "R_kgDONtIfmw",
            strict: true,
            reactionsenabled: true,
            emitmetadata: false,
            inputposition: "top",
            lang: "en",
            loading: "lazy",
            crossorigin: "anonymous",
            pages: {
                characterDetail: {
                    category: "Characters",
                    categoryid: "DIC_kwDONtIfm84CpEJh",
                },
                author: {
                    category: "Authors",
                    categoryid: "DIC_kwDONtIfm84CpEJi",
                },
            },
        },

        // Site metadata
        site: {
            title: 'Perchance Character Database',
            description: 'Community-driven platform for Perchance.org characters and resources',
            version: '3.4.2',
            pageTitle: 'Perchance DBA',
            featuredSections: [
                {
                    title: 'Characters',
                    description: 'Explore a diverse collection of AI-generated characters.',
                    link: 'acc-characters.html'
                },
                {
                    title: 'Lore Books',
                    description: 'Dive into rich worldbuilding resources and lore.',
                    link: ''
                },
                {
                    title: 'Guides',
                    description: 'Learn how to create and use Perchance generators.',
                    link: ''
                }
            ],
            loadingMessages: [
                "Summoning characters from the digital realm...",
                "Brewing a potion of amazing characters...",
                "Consulting the character oracle...",
                "Rolling for character initiative...",
                "Dusting off the character archives...",
                "Convincing characters to make an appearance...",
                "Sending ravens to collect characters...",
                "Preparing the character runway...",
                "Tuning the character radio frequency...",
                "Charging the character portal...",
                "Decoding character transmissions...",
                "Powering up the character generator...",
                "Warming up the character spotlight...",
                "Aligning the character stars...",
                "Polishing character personalities to a shine..."
            ]
        },

        // For navigation
        currentPath: window.location.pathname
    }),

    actions: {
        // Random fun message for loading screens
        getMessage() {
            const messages = this.site.loadingMessages;
            return messages[Math.floor(Math.random() * messages.length)];
        }
    },

    getters: {
        getCurrentPage: (state) => state.currentPath,

        hideLoginButton() {
            return this.currentPath.includes('user-settings');
        }
    }

});

// General Theme configuration and methods
export const piniaTheme = Pinia.defineStore('themeManager', {

    state: () => ({
        isDarkMode: localStorage.getItem('siteTheme') === 'dark',
        currentTheme: localStorage.getItem('siteTheme') || 'dark'
    }),

    actions: {
        // Toggle between light and dark themes
        toggleTheme(theme) {
            console.log('Toggling theme:', theme);
            const currentTheme = localStorage.getItem('siteTheme') || this.currentTheme;

            // Toggle logic
            if (currentTheme !== theme) {
                theme = currentTheme === 'light' ? 'dark' : 'light';
                document.body.classList.toggle('dark-theme');
            }

            // Update theme
            localStorage.setItem('siteTheme', theme);
            this.isDarkMode = theme === 'dark';
            this.currentTheme = theme;
        },


        // Initialize theme on page load
        initTheme() {
            const savedTheme = localStorage.getItem('siteTheme') || 'dark';
            if (savedTheme === 'dark') {
                document.body.classList.add('dark-theme');
            }
            this.isDarkMode = savedTheme === 'dark';
            this.currentTheme = savedTheme;

            // Save the theme to the local storage
            localStorage.setItem('siteTheme', savedTheme);
        }
    },

    getters: {
        themeIcon: (state) => {
            switch (state.currentTheme) {
                case 'dark':
                    return 'fas fa-moon';
                case 'auto':
                    return 'fas fa-circle-half-stroke';
                default:
                    return 'fas fa-sun';
            }
        }
    }

});

// User data store and methods
const PROFILE_CACHE_MINUTES = 10;

function readStoredUser() {
    try {
        return JSON.parse(localStorage.getItem('user_basic_info')) || {};
    } catch {
        return {};
    }
}

// Avatar URLs are stable (avatar.png is overwritten), so a version param busts the browser cache
function versionedAvatar(url, version) {
    if (!url) return url;
    const separator = url.includes('?') ? '&' : '?';
    return `${url.split(/[?&]v=/)[0]}${separator}v=${encodeURIComponent(version || '')}`;
}

export const piniaUser = Pinia.defineStore('userManager', {

    state: () => ({
        userData: readStoredUser(),
        isLoggedIn: localStorage.getItem('user_logged_in') === 'true',
        loading: false
    }),

    actions: {
        /**
         * Load the session and the profile.
         * The session is read locally; the profile is re-fetched at most every few minutes.
         * @param {boolean} force - Ignore the profile cache
         */
        async getUser(force = false) {
            try {
                const cachedAt = Number(localStorage.getItem('user_profile_cached_at') || 0);
                const cacheFresh = Date.now() - cachedAt < PROFILE_CACHE_MINUTES * 60 * 1000;

                const { user, data, error } = await DatabaseService.getUserProfile({
                    skipProfile: !force && cacheFresh && this.isLoggedIn && !!this.userData?.id
                });

                if (!user) {
                    this.clearUser();
                    if (error && error !== 'Not authenticated') console.error('Error loading user profile:', error);
                    return;
                }

                // Profile skipped: the cached copy is still valid for this user
                if (!data && !error && this.userData?.id === user.id) {
                    this.isLoggedIn = true;
                    return;
                }

                if (error || !data) {
                    console.error('Error loading user profile:', error);
                    return;
                }

                this.userData = {
                    id: user.id,
                    email: user.email,
                    ...data,
                    avatar_url: versionedAvatar(data.avatar_url, data.updated_at)
                };
                this.isLoggedIn = true;

                localStorage.setItem('user_logged_in', 'true');
                localStorage.setItem('user_basic_info', JSON.stringify(this.userData));
                localStorage.setItem('user_profile_cached_at', String(Date.now()));
            } catch (error) {
                console.error('Error fetching user data:', error);
            }
        },

        /**
         * Use a freshly uploaded avatar and return the URL to display.
         * @param {string} url - Public URL of the avatar
         */
        async fetchAndCacheAvatar(url) {
            const avatarUrl = versionedAvatar(url, Date.now());
            this.userData = { ...this.userData, avatar_url: avatarUrl };
            localStorage.setItem('user_basic_info', JSON.stringify(this.userData));
            return avatarUrl;
        },

        clearUser() {
            this.userData = {};
            this.isLoggedIn = false;
            localStorage.setItem('user_logged_in', 'false');
            localStorage.removeItem('user_basic_info');
            localStorage.removeItem('user_profile_cached_at');
            // The cached catalog may hold NSFW content unlocked by the session
            clearSessionCache();
        },

        async signOut() {
            this.loading = true;
            try {
                const result = await DatabaseService.signOut();
                if (result === true) {
                    this.clearUser();
                } else if (result?.error) {
                    console.error('Sign out failed:', result.error);
                }
            } catch (error) {
                console.error('Unexpected error during logout:', error);
            } finally {
                this.loading = false;
            }
        }
    },

    getters: {
        userIsLoggedIn() {
            return this.isLoggedIn;
        },

        // Kept for pages that still read it; the state is already hydrated from localStorage
        getUserData() {
            return this.userData;
        },

        showNsfw() {
            return this.userData.show_nsfw || false;
        },
    }

});
