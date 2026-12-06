// Endpoints shared by every page.
export const AppConfig = {
    // Cloudflare Worker (workers/api): catalog, images and NSFW gating. Required.
    // If characters.quest is ever lost, use 'https://perchance-db-api.nosfertm.workers.dev'
    apiBaseUrl: 'https://db.characters.quest',

    // Direct GitHub access for SFW downloads
    rawContentBase: 'https://raw.githubusercontent.com/nosfertm/perchance-character-database/main/',
    categoriesUrl: 'https://raw.githubusercontent.com/nosfertm/perchance-character-database/main/categories.json',

    cache: {
        catalogMinutes: 2,         // Ask for changes after this (only what changed is downloaded)
        categoriesMinutes: 24 * 60
    }
};
