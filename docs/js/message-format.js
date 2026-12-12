/**
 * Message text of a character (initial messages, role instruction) as HTML for v-html.
 * The text comes from the character's author, so it is escaped first; only then do line
 * breaks become <br>. Nothing the text contains can be markup.
 *
 * @param {string} content - The raw text
 * @returns {string} - Safe HTML
 */
export function formatMessageContent(content) {
    if (!content) return '';
    return String(content)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
        .replace(/\r\n|\r|\n/g, '<br>');
}
