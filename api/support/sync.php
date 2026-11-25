<?php
// ZOOD PDF support relay: the cron job. In hPanel › Advanced › Cron Jobs, run
//   php /home/<you>/public_html/api/support/sync.php
// every 15 minutes. It files anything GitHub refused earlier, writes vote
// counts onto the idea issues, and brings your GitHub labels back.
declare(strict_types=1);
if (PHP_SAPI !== 'cli') {
    // Run from the web, not by the cron job: say so in the host's error log, so a cron set up the wrong way is
    // noticed (pre-launch audit PDF-14). Run it as "php …/sync.php", not with wget or curl.
    error_log('ZOOD PDF support relay: sync.php runs only as "php sync.php" from cron, not from the web');
    http_response_code(404);
    exit;
}
require __DIR__ . '/lib.php';
echo json_encode(sync(240)), "\n";
