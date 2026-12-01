interface BridgeEnv {
  SUPABASE_URL?: string;
  VITE_SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  SUPABASE_ANON_KEY?: string;
  VITE_SUPABASE_ANON_KEY?: string;
}

const CRAWLER_UA_RE =
  /facebookexternalhit|facebot|meta-externalagent|twitterbot|whatsapp|telegrambot|linkedinbot|slackbot|discordbot|pinterest/i;

function sfwCrawlerHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Trending Viral Clips 2026</title>
  <meta name="description" content="Watch the latest trending entertainment clips." />
  <meta property="og:type" content="website" />
  <meta property="og:title" content="Trending Viral Clips 2026" />
  <meta property="og:description" content="Watch the latest trending entertainment clips." />
  <meta name="twitter:card" content="summary" />
  <meta name="twitter:title" content="Trending Viral Clips 2026" />
  <meta name="twitter:description" content="Watch the latest trending entertainment clips." />
</head>
<body style="margin:0;font-family:system-ui,-apple-system,sans-serif;background:#0f172a;color:#f8fafc;display:grid;place-items:center;min-height:100vh;">
  <main style="text-align:center;padding:24px;max-width:460px;">
    <h1 style="font-size:1.5rem;margin:0 0 8px;">Trending Viral Clips 2026</h1>
    <p style="color:#94a3b8;margin:0;">Watch the latest trending entertainment clips.</p>
  </main>
</body>
</html>`;
}

function encodeBase64Utf8(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function humanBridgeHtml(encodedTarget: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex,nofollow" />
  <title>Opening Clip...</title>
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
      background: #0b1120;
      color: #f8fafc;
    }
    .card {
      text-align: center;
      padding: 28px 24px;
      border-radius: 16px;
      background: #111827;
      border: 1px solid #1f2937;
      max-width: 360px;
      width: calc(100% - 32px);
      box-shadow: 0 20px 45px rgba(0,0,0,0.45);
    }
    .spinner {
      width: 34px;
      height: 34px;
      border: 3px solid #334155;
      border-top-color: #38bdf8;
      border-radius: 50%;
      margin: 0 auto 14px;
      animation: spin 0.75s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
    h1 { font-size: 1.05rem; margin: 0 0 6px; font-weight: 600; }
    p { font-size: 0.875rem; color: #94a3b8; margin: 0 0 18px; }
    a.btn {
      display: inline-block;
      padding: 10px 18px;
      border-radius: 10px;
      background: #0284c7;
      color: #ffffff;
      text-decoration: none;
      font-weight: 600;
      font-size: 0.9rem;
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="spinner"></div>
    <h1>Preparing your video...</h1>
    <p>Redirecting you safely in a moment.</p>
    <a id="continue-btn" class="btn" href="#">Click here to continue</a>
  </div>
  <script>
    (function () {
      try {
        var raw = atob("${encodedTarget}");
        var bytes = new Uint8Array(raw.length);
        for (var i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
        var dest = new TextDecoder().decode(bytes);
        if (/^https?:\\/\\//i.test(dest)) {
          var btn = document.getElementById("continue-btn");
          if (btn) btn.setAttribute("href", dest);
          setTimeout(function () {
            window.location.replace(dest);
          }, 300);
        }
      } catch (e) {}
    })();
  </script>
</body>
</html>`;
}

export const onRequestGet: PagesFunction<BridgeEnv> = async (context) => {
  const ua = context.request.headers.get('user-agent') || '';
  if (CRAWLER_UA_RE.test(ua)) {
    return new Response(sfwCrawlerHtml(), {
      status: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'public, max-age=300',
      },
    });
  }

  const rawCode = String(context.params.code || '').trim();
  const code = rawCode.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!code) {
    return new Response('Invalid link code.', { status: 400 });
  }

  const sbUrl = (context.env.SUPABASE_URL || context.env.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const sbKey = (
    context.env.SUPABASE_SERVICE_ROLE_KEY ||
    context.env.SUPABASE_ANON_KEY ||
    context.env.VITE_SUPABASE_ANON_KEY ||
    ''
  ).trim();

  if (!sbUrl || !sbKey) {
    return new Response('Bridge configuration missing.', { status: 500 });
  }

  const lookupRes = await fetch(
    `${sbUrl}/rest/v1/short_links?code=eq.${encodeURIComponent(code)}&select=code,target_url,clicks&limit=1`,
    {
      headers: {
        apikey: sbKey,
        Authorization: `Bearer ${sbKey}`,
      },
    }
  );

  if (!lookupRes.ok) {
    return new Response('Unable to resolve link.', { status: 502 });
  }

  const rows = (await lookupRes.json()) as Array<{ code: string; target_url: string; clicks: number }>;
  const row = rows?.[0];
  if (!row?.target_url) {
    return new Response('Short link not found.', { status: 404 });
  }

  // Increment click counter asynchronously
  context.waitUntil(
    fetch(`${sbUrl}/rest/v1/short_links?code=eq.${encodeURIComponent(code)}`, {
      method: 'PATCH',
      headers: {
        apikey: sbKey,
        Authorization: `Bearer ${sbKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ clicks: (row.clicks || 0) + 1 }),
    }).catch(() => undefined)
  );

  const encodedTarget = encodeBase64Utf8(row.target_url);
  return new Response(humanBridgeHtml(encodedTarget), {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
};
