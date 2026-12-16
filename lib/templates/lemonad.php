<?php
declare(strict_types=1);
header('Cache-Control: no-store');
header('Referrer-Policy: no-referrer');
// __OPS_RUNTIME__
$logger = getenv('OPSVAULT_LOG_FILE');
if ($logger && is_file($logger)) require_once $logger;
$token = getenv('LEMONAD_TOKEN');
$offer = '__OFFER__';
$context = ['provider' => 'lemonad', 'offer_id' => $offer, 'partner_offer_id' => $offer, 'release' => '__RELEASE__'];
if (function_exists('ops_trace')) {
    $trace = ops_trace($_POST['_ops_visit'] ?? null);
    if ($trace !== '') $context['trace_id'] = $trace;
}
function field(string $key): string {
    return is_string($_POST[$key] ?? null) ? trim($_POST[$key]) : '';
}
$contact = [];
function failLead(int $status, string $event): never {
    global $context, $contact;
    if (function_exists('opsvault_log')) opsvault_log($event, 'error', '', $context, $contact);
    http_response_code($status);
    header('Content-Type: text/plain; charset=utf-8');
    exit('Unable to confirm your request. Please contact support.');
}
if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    header('Allow: POST');
    http_response_code(405);
    exit;
}
if (!$token || preg_match('/[\r\n]/', $token) || !function_exists('curl_init')) failLead(503, 'lead.not_sent');
$name = field('name');
$phone = field('phone');
if (!$name || strlen($name) > 400 || !preg_match('/^[+0-9() .-]{6,40}$/D', $phone)) failLead(422, 'lead.not_sent');
$contact = ['name' => $name, 'phone' => $phone];
$data = $contact + ['offerId' => $offer, 'ip' => $_SERVER['REMOTE_ADDR'] ?? ''];
foreach (['utm_source','utm_medium','utm_campaign','utm_content','utm_term','clickid','subid'] as $key) {
    $value = field($key);
    if ($value !== '' && strlen($value) <= 128) {
        $data[$key] = $value;
        $context[$key === 'clickid' ? 'click_id' : $key] = $value;
    }
}
$curl = curl_init('https://sendmelead.com/api/v3/lead/add');
curl_setopt_array($curl, [
    CURLOPT_RETURNTRANSFER => true, CURLOPT_POST => true,
    CURLOPT_POSTFIELDS => json_encode($data, JSON_INVALID_UTF8_SUBSTITUTE),
    CURLOPT_HTTPHEADER => ['Content-Type: application/json', 'X-Token: ' . $token],
    CURLOPT_CONNECTTIMEOUT => 5, CURLOPT_TIMEOUT => 20, CURLOPT_FOLLOWLOCATION => false,
    CURLOPT_SSL_VERIFYHOST => 2, CURLOPT_SSL_VERIFYPEER => true
]);
if (defined('OPS_RELEASE') && function_exists('opsvault_log')) opsvault_log('lead.dispatch', 'info', '', $context, $contact);
$raw = curl_exec($curl);
$context['response_code'] = curl_getinfo($curl, CURLINFO_HTTP_CODE);
$context['duration_ms'] = round(curl_getinfo($curl, CURLINFO_TOTAL_TIME) * 1000);
if ($raw === false) failLead(502, 'lead.transport_error');
if ($context['response_code'] < 200 || $context['response_code'] >= 300) failLead(502, 'lead.http_error');
$response = json_decode($raw, true);
if (!is_array($response)) failLead(502, 'lead.invalid_response');
if (!empty($response['errors']) || !empty($response['error'])) failLead(502, 'lead.rejected');
if (($response['result'] ?? null) !== 'ok') failLead(502, 'lead.response_unconfirmed');
$context['partner_result'] = 'ok';
$context['local_click_id'] = $response['localClickId'] ?? '';
$context['partner_lead_id'] = $response['id'] ?? '';
if (function_exists('opsvault_log')) opsvault_log('lead.accepted', 'info', '', $context, $contact);
header('Location: success.php', true, 303);
exit;
