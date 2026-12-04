// Import the pinia store
import { piniaUser, piniaTheme, piniaSiteConfig } from './store.js';
import { mountPage } from './app-shell.js';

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
        created() {
            piniaTheme().initTheme();
        },
        async mounted() {
            await this.stUser.getUser();
        }
    });
});
