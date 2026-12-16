<?php
$logger = getenv('OPSVAULT_LOG_FILE');
if ($logger && is_file($logger)) require_once $logger;
header('Cache-Control: no-store');
header('Referrer-Policy: no-referrer');
?>
