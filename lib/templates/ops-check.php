<?php
// Environment check only. Never submit a lead or return credentials, paths or client IDs.
declare(strict_types=1);
define('OPSVAULT_LOG_HINTS_ONLY', true);
require __DIR__.'/ops-runtime.php';
$token = getenv('LEMONAD_TOKEN');
$ready = PHP_VERSION_ID >= 80200 && function_exists('curl_init')
    && $token && trim($token) !== '' && !preg_match('/[\r\n]/', $token)
    && function_exists('opsvault_log') && function_exists('opsvault_log_secret')
    && function_exists('opsvault_log_landing_url') && opsvault_log_landing_url() !== ''
    && preg_match('/^[a-f0-9]{64}$/D', opsvault_log_secret());
header('Content-Type: text/plain; charset=UTF-8');
http_response_code($ready ? 200 : 503);
echo $ready ? 'Environment configured. Delivery not tested.' : 'Environment incomplete.';
