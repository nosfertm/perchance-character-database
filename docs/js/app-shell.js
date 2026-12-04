import { piniaUser, piniaTheme, piniaSiteConfig } from './store.js';
import LoginModalComponent from '../components/modal-login.js';

async function loadTemplate(url) {
    const response = await fetch(url);
    return await response.text();
}

// Stores exposed to the shared components' templates
const storesSetup = () => ({ stTheme: piniaTheme(), stSite: piniaSiteConfig(), stUser: piniaUser() });

/**
 * Create the page's Vue app with Pinia and the shared navbar, footer and login modal, then mount it.
 * @param {Object} rootComponent - Page root component options
 * @param {string} selector - Element to mount the app on
 * @returns {Promise<Object>} The mounted Vue app
 */
export async function mountPage(rootComponent, selector = '#app') {
    const [navbarTemplate, footerTemplate, modalLoginTemplate] = await Promise.all([
        loadTemplate('components/navbar.html'),
        loadTemplate('components/footer.html'),
        loadTemplate('components/modal-login.html')
    ]);

    const app = Vue.createApp(rootComponent);

    app.component('navbar-component', {
        template: navbarTemplate,
        setup: storesSetup
    });

    app.component('footer-component', {
        template: footerTemplate
    });

    app.component('login-modal-component', {
        template: modalLoginTemplate,
        setup: storesSetup,
        ...LoginModalComponent
    });

    app.use(Pinia.createPinia());
    app.mount(selector);
    return app;
}
