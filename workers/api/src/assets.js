/**
 * Cache key of an asset (image or repository file) served by the Worker.
 * `v` is the version the site appends to the URLs of the viewer's own characters, so an edited
 * character gets a fresh edge entry instead of the 30-day old one; without it (or with anything
 * that is not a plain version string) the key is the upstream URL itself, shared by everyone.
 */
export function assetCacheKey(upstream, v) {
    return /^[\w.-]{1,64}$/.test(v ?? '') ? `${upstream}?v=${v}` : upstream;
}
