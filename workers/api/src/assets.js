/**
 * Upstream URL of an asset (image or repository file) served by the Worker.
 * `v` is the character's asset_version, which the site appends to the asset URLs. It goes on the
 * upstream URL, which is the edge cache key (cf.cacheKey needs an Enterprise plan), so a changed
 * file gets a fresh entry instead of the 30-day old one; GitHub ignores the query string. Without
 * it (or with anything that is not a plain version string) every caller shares one entry.
 */
export function assetUpstream(upstream, v) {
    return /^[\w.-]{1,64}$/.test(v ?? '') ? `${upstream}?v=${v}` : upstream;
}
