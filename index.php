<?php
// N4: the host (DirectAdmin/LiteSpeed) ignores .htaccess PHP-handler overrides
// for .html, so index.html's filemtime() stamps are executed via this one-line
// include (rewritten from / and /index.html — see .htaccess). include() parses
// the target as a PHP template, which is exactly what the stamps need. Keep
// this file a dumb passthrough; all markup lives in index.html.
include __DIR__ . '/index.html';
