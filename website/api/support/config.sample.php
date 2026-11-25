<?php
// ZOOD PDF support relay: your settings. Copy this file to config.php (same
// folder) and fill it in. config.php is never served to visitors (.htaccess)
// and never goes in git.
return [
    // The MySQL database from hPanel › Databases › MySQL Databases.
    'db_dsn' => 'mysql:host=localhost;dbname=u000000000_zoodsupport;charset=utf8mb4',
    'db_user' => 'u000000000_zood',
    'db_password' => 'the database password',

    // The PRIVATE GitHub repository that receives tickets and ideas, and a
    // fine-grained token for it with "Issues: read and write" and
    // "Contents: read and write" on that repository only.
    'github_repo' => 'MFvision/zood-support',
    'github_token' => 'github_pat_…',

    // Any long random text (at least 24 characters; the relay will not start
    // with this sample text). It turns install numbers and addresses into
    // hashes before they are stored, so the database holds neither.
    'salt' => 'change me to a long random text',

    // Web pages, besides the app's own, that may call the relay. The desktop
    // app (tauri://localhost, tauri.localhost) and pdf.zoodrealty.com are
    // always allowed; '*' is ignored. Add, for example, a test page:
    // 'allowed_origins' => ['http://localhost:5173'],
    'allowed_origins' => [],

    // New ideas show only to the person who sent them until you label them
    // "approved" on GitHub, so nobody can put words on everyone's screen.
    // Set to false to show every new idea to everyone at once.
    'ideas_need_approval' => true,
];
