// Import the pinia store
import { piniaUser, piniaTheme, piniaSiteConfig } from './store.js';
import { mountPage } from './app-shell.js';
import { loadCatalog, imageUrlFor, isNsfwContent } from './catalog.js';

const SHOWCASE_SIZE = 9;
const SHOWCASE_POOL = 60;

// Landing page
document.addEventListener('DOMContentLoaded', async () => {
    await mountPage({
        setup() {
            return {
                stTheme: piniaTheme(),
                stSite: piniaSiteConfig(),
                stUser: piniaUser()
            }
        },
        data() {
            return {
                characterCount: null,
                showcase: []
            };
        },
        created() {
            piniaTheme().initTheme();
        },
        async mounted() {
            this.loadShowcase();
            await this.stUser.getUser();
        },
        methods: {
            // SFW characters with an image for the hero mosaic
            async loadShowcase() {
                try {
                    const characters = await loadCatalog();
                    this.characterCount = characters.length;
                    // A random pick among the most favorited, so the wall changes between visits
                    const popular = characters
                        .filter(character => !isNsfwContent(character) && character.image_path)
                        .sort((a, b) => (b.favorites_count || 0) - (a.favorites_count || 0))
                        .slice(0, SHOWCASE_POOL);
                    this.showcase = popular
                        .map(character => ({ character, order: Math.random() }))
                        .sort((a, b) => a.order - b.order)
                        .slice(0, SHOWCASE_SIZE)
                        .map(({ character }) => character)
                        .map(character => ({ id: character.id, name: character.name, image: imageUrlFor(character) }));
                } catch (error) {
                    console.warn('Showcase unavailable:', error);
                }
            }
        }
    });
});
