const crypto = require('crypto');
const { isHostedOrProduction, protectedIdentifier, redactText } = require('./dataProtection');
const { sendOperationalAlert } = require('./operationalAlerts');

function assignRequestId(request, response, next) {
  const supplied = String(request.get('x-orbit-request-id') || '').trim();
  const requestId = /^[A-Za-z0-9._:-]{8,160}$/.test(supplied) ? supplied : crypto.randomUUID();
  request.orbitRequestId = requestId;
  response.set('x-orbit-request-id', requestId);
  next();
}

function requestRouteTemplate(request) {
  const baseUrl = String(request.baseUrl || '').replace(/[^A-Za-z0-9/_-]/g, '').slice(0, 80);
  const routePath = typeof request.route?.path === 'string'
    ? request.route.path.replace(/[^A-Za-z0-9/:._-]/g, '').slice(0, 160)
    : '';
  return routePath ? `${baseUrl}${routePath}` : 'unmatched-route';
}

function handleApiError(error, request, response, _next) {
  if (error?.name === 'ManagementCommandError' || ['COMMAND_CHECKPOINT_REQUIRED', 'MANAGEMENT_CURSOR_INVALID', 'COMMAND_STATE_NOT_FOUND'].includes(error?.code)) {
    if (error.status === 429) response.set('retry-after', '1');
    response.status(error.status || 409).json({ ok: false, code: error.code, error: error.message,
      ...(error.checkpointRequired ? { checkpointRequired: true } : {}),
      ...(error.operationStatus ? { operationStatus: error.operationStatus, operationId: error.operationId, revision: error.revision } : {}) });
    return;
  }
  if (error?.code === 'MANAGEMENT_PROTOCOL_REQUIRED') {
    response.status(426).json({ ok: false, code: error.code, error: 'Upgrade this client before saving a venue that uses management commands.' });
    return;
  }
  if (error?.name === 'CheckpointError') {
    if (error.status === 429) response.set('retry-after', '1');
    response.status(error.status).json({ ok: false, code: error.code, error: error.message });
    return;
  }
  if (error?.code === 'IDEMPOTENCY_CONFLICT') {
    response.status(409).json({ ok: false, code: error.code, error: 'The operation ID was already used for different content.' });
    return;
  }
  if (error?.type === 'encoding.unsupported') {
    response.status(415).json({ ok: false, code: 'UNSUPPORTED_CONTENT_ENCODING', error: 'Compressed checkpoint requests are unsupported.' });
    return;
  }
  if (error?.name === 'ManagementAccountError' && [400, 404, 409, 503].includes(Number(error.status))) {
    response.status(Number(error.status)).json({
      ok: false,
      error: redactText(error.message, 300),
      code: String(error.code || 'MANAGEMENT_ACCOUNT_ERROR')
    });
    return;
  }
  const errorRef = protectedIdentifier(error?.stack || error?.message || request.orbitRequestId);
  const pathname = requestRouteTemplate(request);
  console.error(JSON.stringify({
    timestamp: new Date().toISOString(),
    event: 'api-error',
    requestRef: protectedIdentifier(request.orbitRequestId),
    method: request.method,
    pathname,
    errorRef,
    message: isHostedOrProduction(process.env)
      ? 'Unhandled API error.'
      : redactText(error instanceof Error ? error.message : 'Request failed.', 300),
    stack: isHostedOrProduction(process.env) ? undefined : redactText(error?.stack, 2000)
  }));
  void sendOperationalAlert('api-error', 'critical', {
    requestRef: protectedIdentifier(request.orbitRequestId),
    method: request.method,
    pathname,
    errorRef
  });
  if (error?.code === 'STATE_REVISION_CONFLICT') {
    response.status(409).json({
      ok: false,
      code: error.code,
      error: 'This venue changed elsewhere. Refresh before replaying the mutation.',
      expectedRevision: error.expectedRevision,
      currentRevision: error.currentRevision
    });
    return;
  }
  if (error?.type === 'entity.too.large') {
    response.status(413).json({ ok: false, error: 'Request payload is too large.', code: 'PAYLOAD_TOO_LARGE' });
    return;
  }
  const isValidation = error instanceof SyntaxError || /\b(required|invalid|must|cannot|expected)\b/i.test(String(error?.message || ''));
  response.status(isValidation ? 400 : 500).json({
    ok: false,
    error: isValidation ? 'Request validation failed.' : 'Request could not be completed.',
    code: isValidation ? 'INVALID_REQUEST' : 'INTERNAL_ERROR',
    requestId: request.orbitRequestId || ''
  });
}

module.exports = {
  assignRequestId,
  handleApiError,
  requestRouteTemplate
};
