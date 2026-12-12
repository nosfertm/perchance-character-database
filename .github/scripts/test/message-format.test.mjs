import assert from 'node:assert/strict';
import test from 'node:test';

import { formatMessageContent } from '../../../docs/js/message-format.js';

test('markup in a message is escaped, never rendered', () => {
    const html = formatMessageContent('<img src=x onerror="alert(1)"><script>alert(\'x\')</script> & more');
    assert.ok(!/<(img|script)/i.test(html));
    assert.equal(html, '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt; &amp; more');
});

test('line breaks become <br> after the escaping', () => {
    assert.equal(formatMessageContent('one\ntwo\r\nthree'), 'one<br>two<br>three');
    assert.equal(formatMessageContent('a < b\nc'), 'a &lt; b<br>c');
});

test('empty input gives an empty string', () => {
    assert.equal(formatMessageContent(''), '');
    assert.equal(formatMessageContent(null), '');
});
