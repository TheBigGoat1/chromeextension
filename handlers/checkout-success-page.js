/**
 * GET /api/checkout-success-page?session_id=…&ext=…
 *
 * Stripe success_url target that always lives on the API (never a missing static file).
 * Client script mirrors payment-success.html: GET /api/payment-success then notify extension.
 * Includes a small dev-facing note about optional payment-success.html at site root.
 */

function buildPage(sessionId, extParam) {
  const sid = JSON.stringify(sessionId);
  const extJson = JSON.stringify(extParam || '');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Payment successful — Profie</title>
  <style>
    :root { --bg:#0b0e11;--card:#12161c;--border:#1f2631;--text:#eaecef;--muted:#8892a0;--ok:#0ecb81;--warn:#f0b90b; }
    *{box-sizing:border-box;margin:0;padding:0}
    body{font-family:Inter,Segoe UI,sans-serif;background:var(--bg);color:var(--text);min-height:100vh;padding:20px;display:flex;align-items:center;justify-content:center}
    .card{max-width:460px;width:100%;background:var(--card);border:1px solid var(--border);border-radius:14px;padding:24px}
    h1{font-size:1.25rem;margin-bottom:8px}
    .dev{font-size:11px;color:var(--muted);margin-top:14px;padding:10px;border:1px dashed var(--border);border-radius:8px;line-height:1.45}
    .dev code{font-size:10px;color:var(--warn)}
    #state-loading{text-align:center;color:var(--muted);font-size:13px}
    #state-success{display:none}
    #state-error{display:none;color:#f6465d;font-size:13px}
    .chip{display:inline-block;margin-top:10px;padding:4px 12px;border-radius:999px;background:rgba(14,203,129,.15);color:var(--ok);font-size:11px;font-weight:700;text-transform:uppercase}
    .btn{margin-top:14px;padding:10px 16px;border-radius:8px;border:none;font-weight:600;cursor:pointer;background:var(--ok);color:#0b0e11;width:100%}
    .btn:disabled{opacity:.6;cursor:not-allowed}
  </style>
</head>
<body>
  <div class="card">
    <div id="state-loading"><p>Confirming payment…</p></div>
    <div id="state-success">
      <h1 id="h1">Payment successful</h1>
      <p id="sub" class="muted" style="color:var(--muted);font-size:13px;margin-top:6px"></p>
      <div id="chip" class="chip" style="display:none"></div>
      <p class="dev" role="note">
        <strong>For hosts / devs:</strong> This URL is served by <code>/api/checkout-success-page</code> so Stripe returns always resolve (no dependency on a static file).
        Optionally deploy <code>payment-success.html</code> at the site root for a richer standalone page — checkout still works without it.
      </p>
      <button type="button" class="btn" id="closeBtn">Return to Profie</button>
    </div>
    <div id="state-error"></div>
  </div>
  <script>
(function () {
  var SESSION_ID = ${sid};
  var EXT_PARAM = ${extJson};
  var PROD_EXTENSION_ID = '';
  var loading = document.getElementById('state-loading');
  var ok = document.getElementById('state-success');
  var err = document.getElementById('state-error');
  var h1 = document.getElementById('h1');
  var sub = document.getElementById('sub');
  var chip = document.getElementById('chip');
  var closeBtn = document.getElementById('closeBtn');

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function sendExternalMessage(extensionId, payload) {
    return new Promise(function (resolve) {
      try {
        chrome.runtime.sendMessage(extensionId, payload, function (response) {
          var e = chrome.runtime.lastError;
          if (e) return resolve({ ok: false, error: e.message });
          resolve(response || { ok: true });
        });
      } catch (ex) {
        resolve({ ok: false, error: ex.message });
      }
    });
  }

  async function notifyExtensionWithRetry() {
    var candidates = [EXT_PARAM, PROD_EXTENSION_ID].filter(Boolean);
    if (!chrome || !chrome.runtime || !chrome.runtime.sendMessage || candidates.length === 0) {
      return { delivered: false };
    }
    var payload = { type: 'subscription-activated', sessionId: SESSION_ID };
    for (var attempt = 1; attempt <= 10; attempt++) {
      var results = await Promise.allSettled(candidates.map(function (id) {
        return sendExternalMessage(id, payload);
      }));
      var hit = results.map(function (r) { return r.status === 'fulfilled' ? r.value : null; })
        .find(function (v) { return v && v.ok; });
      if (hit) return { delivered: true, snapshot: hit.snapshot || null };
      if (attempt < 10) await sleep(3000);
    }
    return { delivered: false };
  }

  async function run() {
    if (!SESSION_ID) {
      loading.style.display = 'none';
      err.style.display = 'block';
      err.textContent = 'Missing session_id. Open checkout again from the Profie extension.';
      return;
    }
    try {
      var origin = window.location.origin;
      await fetch(origin + '/api/payment-success?session_id=' + encodeURIComponent(SESSION_ID), {
        method: 'GET',
        credentials: 'include'
      });
    } catch (e) {
      console.warn('[checkout-success-page] confirm:', e);
    }
    var result = await notifyExtensionWithRetry();
    loading.style.display = 'none';
    ok.style.display = 'block';
    var plan = (result.snapshot && result.snapshot.plan) || 'pro';
    var label = plan === 'premium' ? 'Premium' : 'Pro';
    h1.textContent = 'Payment successful';
    chip.style.display = 'inline-block';
    chip.textContent = label + ' plan activated';
    sub.textContent = result.delivered
      ? 'Your extension has been updated — you can trade on the new plan.'
      : 'Payment recorded. Open the Profie extension to finish syncing (no refresh needed).';
  }

  closeBtn.addEventListener('click', function () {
    try { window.close(); } catch (_) {}
    setTimeout(function () {
      closeBtn.textContent = 'Close this tab, then click Profie in the toolbar';
      closeBtn.disabled = true;
    }, 300);
  });

  run().catch(function (e) {
    console.error(e);
    loading.style.display = 'none';
    ok.style.display = 'block';
    h1.textContent = 'Payment received';
    sub.textContent = 'Open the Profie extension to confirm your plan.';
  });
})();
  </script>
</body>
</html>`;
}

async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.status(405).send('Method not allowed');
  }

  const sessionId = (req.query.session_id || req.query.sessionId || '').toString().trim();
  const extRaw = (req.query.ext || '').toString().trim();

  if (!sessionId || !/^cs_[A-Za-z0-9_]+$/.test(sessionId)) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(400).send(
      `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Checkout return</title></head><body style="font-family:sans-serif;padding:24px;background:#0b0e11;color:#eaecef"><p>Invalid or missing <code>session_id</code>. Start checkout again from the Profie extension.</p></body></html>`
    );
  }

  let extSafe = extRaw;
  try {
    extSafe = decodeURIComponent(extRaw);
  } catch (_) {
    extSafe = extRaw;
  }
  if (extSafe && !/^[a-p]{32}$/.test(extSafe)) {
    extSafe = '';
  }

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).send(buildPage(sessionId, extSafe));
}

module.exports = handler;
