// Endpoints shared by every page.
export const AppConfig = {
    // Cloudflare Worker (workers/api). Set to null to read straight from Supabase/GitHub.
    // If characters.quest is ever lost, use 'https://perchance-db-api.nosfertm.workers.dev'
    apiBaseUrl: 'https://db.characters.quest',

    // Direct GitHub access for text files and as a fallback for images
    rawContentBase: 'https://raw.githubusercontent.com/nosfertm/perchance-character-database/main/',
    categoriesUrl: 'https://raw.githubusercontent.com/nosfertm/perchance-character-database/main/categories.json',

    cache: {
        catalogMinutes: 10,        // Re-validate the catalog after this (cheap 304 when unchanged)
        categoriesMinutes: 24 * 60
    }
};
