/* Run: node backend/scripts/test-invoices-owner-public-verify.js */
const assert = require('assert');
const path = require('path');

const {
  registerInvoicesOwnerRoutes,
  ioIsWellFormedVerifyToken,
  ioPublicPathAction,
  ioPublicAttachmentMeta,
  IO_STATUS,
} = require(path.join(__dirname, '..', 'invoices_owner.js'));

function fakeApp() {
  const routes = new Map();
  return {
    routes,
    get(routePath, handler) {
      routes.set(`GET ${routePath}`, handler);
    },
    post() {},
    put() {},
    delete() {},
  };
}

function makeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

function makeReq(params = {}, headers = {}) {
  return {
    params,
    query: {},
    headers,
    socket: { remoteAddress: '127.0.0.1' },
  };
}

function fakePool({ invoice, actions = [], attachments = [], chainUsers = [] } = {}) {
  return {
    async query(sql, params = []) {
      const s = String(sql).replace(/\s+/g, ' ').trim();
      if (s.includes('FROM invoices_owner WHERE verify_token')) {
        if (!invoice || invoice.verify_token !== params[0]) return { rows: [] };
        return { rows: [invoice] };
      }
      if (s.includes('FROM invoices_owner_actions WHERE invoice_id')) {
        return {
          rows: actions.filter((a) => a.invoice_id === params[0]),
        };
      }
      if (s.includes('FROM invoices_owner_attachments WHERE invoice_id')) {
        return {
          rows: attachments.filter((a) => a.invoice_id === params[0]),
        };
      }
      if (
        s.includes('FROM invoices_owner_attachments') &&
        s.includes('WHERE id =') &&
        s.includes('invoice_id')
      ) {
        const row = attachments.find(
          (a) => a.id === params[0] && a.invoice_id === params[1],
        );
        return { rows: row ? [row] : [] };
      }
      if (s.includes('FROM users WHERE lower(trim(email))')) {
        return { rows: [] };
      }
      if (s.includes('FROM users') && s.includes('ORDER BY id ASC')) {
        // circulation chain lookups — return empty → current_waiting_on null is fine
        return { rows: chainUsers };
      }
      if (s.includes('FROM users WHERE id')) {
        return { rows: [] };
      }
      return { rows: [] };
    },
  };
}

(async () => {
  // --- helpers ---
  assert.strictEqual(ioIsWellFormedVerifyToken(''), false);
  assert.strictEqual(ioIsWellFormedVerifyToken('   '), false);
  assert.strictEqual(ioIsWellFormedVerifyToken('short'), false);
  assert.strictEqual(ioIsWellFormedVerifyToken('has spaces in token!!'), false);
  assert.strictEqual(ioIsWellFormedVerifyToken('a'.repeat(200)), false);
  const goodToken = 'AbCdEfGhIjKlMnOpQrStUvWxYz012345';
  assert.strictEqual(ioIsWellFormedVerifyToken(goodToken), true);
  assert.strictEqual(ioIsWellFormedVerifyToken('tok_with-dash_ok123456'), true);

  const publicAction = ioPublicPathAction({
    id: '9',
    actor_user_id: '3',
    actor_user_name: 'QS',
    action: 'approve',
    comment: 'secret note',
    notes: 'also secret',
    created_at: '2026-01-01T00:00:00.000Z',
  });
  assert.deepStrictEqual(publicAction, {
    id: 9,
    actor_user_id: 3,
    actor_user_name: 'QS',
    action: 'approve',
    created_at: '2026-01-01T00:00:00.000Z',
  });
  assert.ok(!('comment' in publicAction));
  assert.ok(!('notes' in publicAction));

  assert.deepStrictEqual(
    ioPublicAttachmentMeta({
      id: '4',
      file_name: 'a.pdf',
      mime_type: 'application/pdf',
      created_at: '2026-02-01T00:00:00.000Z',
      data_base64: 'SHOULD_NOT_APPEAR',
    }),
    {
      id: 4,
      file_name: 'a.pdf',
      mime_type: 'application/pdf',
      created_at: '2026-02-01T00:00:00.000Z',
    },
  );

  // --- route smoke ---
  const pendingInvoice = {
    id: 42,
    verify_token: goodToken,
    project_id: 7,
    project_name: 'Gate Villa',
    extract_number: 'final 01',
    status: IO_STATUS.PENDING_QS,
    created_at: '2026-03-01T10:00:00.000Z',
    approved_at: null,
  };
  const actions = [
    {
      id: 1,
      invoice_id: 42,
      actor_user_id: 2,
      actor_user_name: 'Creator',
      action: 'submit',
      comment: 'internal comment',
      created_at: '2026-03-01T10:00:00.000Z',
    },
  ];
  const attachments = [
    {
      id: 11,
      invoice_id: 42,
      file_name: 'extract.pdf',
      mime_type: 'application/pdf',
      created_at: '2026-03-01T10:05:00.000Z',
      data_base64: 'ZmFrZQ==',
      storage_backend: 'db',
      storage_key: null,
    },
  ];

  const appPending = fakeApp();
  registerInvoicesOwnerRoutes(appPending, fakePool({
    invoice: pendingInvoice,
    actions,
    attachments,
  }), { runNotificationSafely: async () => {} });

  const publicVerify = appPending.routes.get('GET /invoices-owner/public-verify/:token');
  const publicAtt = appPending.routes.get(
    'GET /invoices-owner/public-verify/:token/attachments/:attachmentId',
  );
  assert.ok(typeof publicVerify === 'function', 'public verify route registered');
  assert.ok(typeof publicAtt === 'function', 'public attachment route registered');
  assert.ok(
    appPending.routes.has('GET /invoices-owner/verify/:token'),
    'authenticated verify route still registered',
  );
  assert.ok(
    appPending.routes.has('GET /invoices-owner/:id/attachments/:attachmentId'),
    'authenticated attachment route still registered',
  );

  // empty token
  let res = makeRes();
  await publicVerify(makeReq({ token: '' }), res);
  assert.strictEqual(res.statusCode, 400);
  assert.strictEqual(res.body.error, 'token required');

  // malformed token
  res = makeRes();
  await publicVerify(makeReq({ token: 'bad!' }), res);
  assert.strictEqual(res.statusCode, 400);
  assert.strictEqual(res.body.error, 'invalid token');

  // not found
  const appMissing = fakeApp();
  registerInvoicesOwnerRoutes(appMissing, fakePool({}), {
    runNotificationSafely: async () => {},
  });
  res = makeRes();
  await appMissing.routes.get('GET /invoices-owner/public-verify/:token')(
    makeReq({ token: goodToken }),
    res,
  );
  assert.strictEqual(res.statusCode, 404);

  // pending: no attachment metadata
  res = makeRes();
  await publicVerify(makeReq({ token: goodToken }), res);
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(res.body.is_fully_approved, false);
  assert.strictEqual(res.body.attachments_available, false);
  assert.deepStrictEqual(res.body.attachments, []);
  assert.strictEqual(res.body.project_name, 'Gate Villa');
  assert.strictEqual(res.body.extract_number, 'final 01');
  assert.strictEqual(res.body.path_actions.length, 1);
  assert.ok(!('comment' in res.body.path_actions[0]));
  assert.ok(!('notes' in res.body));
  assert.ok(!('return_reason' in res.body));
  assert.ok(!('om_checklist' in res.body));
  assert.ok(!('sent_to_client' in res.body));
  assert.ok(!('client_replied' in res.body));
  assert.ok(!('collected' in res.body));
  assert.ok(!('id' in res.body), 'public verify must not expose invoice id');

  // pending attachment download → 403
  res = makeRes();
  await publicAtt(makeReq({ token: goodToken, attachmentId: '11' }), res);
  assert.strictEqual(res.statusCode, 403);
  assert.strictEqual(res.body.error, 'attachments_locked');

  // approved: attachments metadata exposed; download works
  const approvedInvoice = {
    ...pendingInvoice,
    status: IO_STATUS.APPROVED,
    approved_at: '2026-03-10T12:00:00.000Z',
  };
  const appApproved = fakeApp();
  registerInvoicesOwnerRoutes(appApproved, fakePool({
    invoice: approvedInvoice,
    actions,
    attachments,
  }), { runNotificationSafely: async () => {} });

  res = makeRes();
  await appApproved.routes.get('GET /invoices-owner/public-verify/:token')(
    makeReq({ token: goodToken }),
    res,
  );
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(res.body.is_fully_approved, true);
  assert.strictEqual(res.body.attachments_available, true);
  assert.strictEqual(res.body.attachments.length, 1);
  assert.deepStrictEqual(res.body.attachments[0], {
    id: 11,
    file_name: 'extract.pdf',
    mime_type: 'application/pdf',
    created_at: '2026-03-01T10:05:00.000Z',
  });
  assert.ok(!('data_base64' in res.body.attachments[0]));

  res = makeRes();
  await appApproved.routes.get(
    'GET /invoices-owner/public-verify/:token/attachments/:attachmentId',
  )(makeReq({ token: goodToken, attachmentId: '11' }), res);
  assert.strictEqual(res.statusCode, 200);
  assert.deepStrictEqual(res.body, {
    file_name: 'extract.pdf',
    mime_type: 'application/pdf',
    data_base64: 'ZmFrZQ==',
  });

  // wrong attachment id → 404
  res = makeRes();
  await appApproved.routes.get(
    'GET /invoices-owner/public-verify/:token/attachments/:attachmentId',
  )(makeReq({ token: goodToken, attachmentId: '999' }), res);
  assert.strictEqual(res.statusCode, 404);

  console.log('invoices_owner public-verify tests: ok');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
