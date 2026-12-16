<?php
declare(strict_types=1);
if ($_SERVER['REQUEST_METHOD'] !== 'POST') { http_response_code(405); exit; }
if (($_SERVER['HTTP_SEC_FETCH_SITE'] ?? 'same-origin') !== 'same-origin') { http_response_code(403); exit; }
if ((int)($_SERVER['CONTENT_LENGTH'] ?? 0) > 1024) { http_response_code(413); exit; }
define('OPSVAULT_LOG_HINTS_ONLY', true);
require __DIR__.'/ops-runtime.php';
$input = json_decode(file_get_contents('php://input', false, null, 0, 1025), true, 4);
$trace = ops_trace($input['visit'] ?? null);
if (!$trace || !function_exists('opsvault_log')) { http_response_code(403); exit; }
$stats = $input['stats'] ?? null;
// depth %, form visible, first interaction, submit attempt, ten bands (seconds).
$limits = array_merge([100,1,1,1], array_fill(0,10,7200));
if (!is_array($stats) || array_keys($stats) !== array_keys($limits)) { http_response_code(422); exit; }
foreach ($limits as $i => $max) {
    if (!is_int($stats[$i]) || $stats[$i] < 0 || $stats[$i] > $max) { http_response_code(422); exit; }
}
$seconds = array_sum(array_slice($stats,4));
if ($seconds > 7210) { http_response_code(422); exit; }
$status = opsvault_log('landing.metrics','info','',[
    'provider'=>'lemonad', 'offer_id'=>OPS_OFFER, 'release'=>OPS_RELEASE,
    'trace_id'=>$trace, 'request_id'=>'visit:'.$trace, 'duration_ms'=>$seconds*1000,
    'step'=>'v1:'.implode(':',$stats)
]);
http_response_code(in_array($status,[200,201],true) ? 204 : 502);
