const Misc = {
    /**
     * Emit a console log based on the debug flag.
     * @param {boolean} showMessage - Whether or not to show the message.
     * @param {string} message - The log message to display.
     * @param {...any} additionalParams - Additional parameters to log.
     */
    counter: 1,
    debug(showMessage, message, ...additionalParams) {
        if (showMessage) {
            console.log(`[${this.counter}] ${message}`, ...additionalParams);
            this.counter++;
        }
    }
};

const ToastUtils = {
    /**
     * Initialize toast container if it doesn't exist
     */
    initToastContainer() {
        if (!document.querySelector('.toast-container')) {
            const container = document.createElement('div');
            container.className = 'toast-container position-fixed bottom-0 end-0 p-3';
            document.body.appendChild(container);
        }
    },


    isDarkMode() {
        return localStorage.getItem('siteTheme') === 'dark';
    },

    getIconForType(type) {
        const icons = {
            success: 'check-circle',
            error: 'exclamation-octagon',
            warning: 'exclamation-triangle',
            info: 'info-circle'
        };
        return icons[type] || icons.info;
    },

    /**
     * Show a toast notification
     * @param {string} message - Toast message
     * @param {string} title - Toast title
     * @param {string} type - Toast type (success, error, warning, info)
     */
    showToast(message, title = 'Notification', type = 'info') {
        this.initToastContainer();

        const toastId = 'toast_' + Date.now();
        const darkMode = this.isDarkMode();
        const icon = this.getIconForType(type);

        const toastHTML = `
            <div id="${toastId}" class="toast ${darkMode ? 'bg-dark' : ''}" role="alert" aria-live="assertive" aria-atomic="true">
                <div class="toast-header ${darkMode ? 'bg-dark text-white border-secondary' : ''}">
                    <i class="bi bi-${icon} me-2"></i>
                    <strong class="me-auto">${title}</strong>
                    <small class="${darkMode ? 'text-white-50' : ''}"">just now</small>
                    <button type="button" class="btn-close ${darkMode ? 'btn-close-white' : ''}" data-bs-dismiss="toast" aria-label="Close"></button>
                </div>
                <div class="toast-body ${darkMode ? 'text-white' : ''}">
                    ${message}
                </div>
            </div>
        `;

        const container = document.querySelector('.toast-container');
        container.insertAdjacentHTML('beforeend', toastHTML);

        const toastElement = document.getElementById(toastId);
        const toast = new bootstrap.Toast(toastElement);
        toast.show();

        // Remove toast after it's hidden
        toastElement.addEventListener('hidden.bs.toast', () => {
            toastElement.remove();
        });
    }
};

export { Misc, ToastUtils };