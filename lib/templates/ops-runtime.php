<?php
declare(strict_types=1);
header('Cache-Control: no-store');
header('Referrer-Policy: no-referrer');
const OPS_RELEASE = '__RELEASE__';
const OPS_OFFER = '__OFFER__';
$logger = getenv('OPSVAULT_LOG_FILE');
if ($logger && is_file($logger) && is_readable($logger)) {
    require_once $logger;
}

function ops_signature(string $visit): string {
    if (!function_exists('opsvault_log_secret')) return '';
    return hash_hmac('sha256', 'metrics-v1:'.OPS_RELEASE.':'.$visit, opsvault_log_secret());
}

function ops_visit(): string {
    if (!function_exists('opsvault_log_secret')) return '';
    $visit = time().'.'.bin2hex(random_bytes(16));
    return $visit.'.'.ops_signature($visit);
}

function ops_trace($value): string {
    if (!is_string($value) || !preg_match('/^(\d{10})\.([a-f0-9]{32})\.([a-f0-9]{64})$/D', $value, $m)) return '';
    if (abs(time() - (int)$m[1]) > 7200 || !hash_equals(ops_signature($m[1].'.'.$m[2]), $m[3])) return '';
    return $m[2];
}
