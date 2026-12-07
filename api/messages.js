// API lưu và lấy tin nhắn (gọi Upstash Redis qua REST, không cần cài thư viện)
const REDIS_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const REDIS_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const KEY = 'chat:global';
const MAX_MESSAGES = 200; // chỉ giữ 200 tin gần nhất

async function redis(...command) {
  const r = await fetch(REDIS_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${REDIS_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(command),
  });
  const data = await r.json();
  if (data.error) throw new Error(data.error);
  return data.result;
}

const clean = (v, max) => String(v ?? '').trim().slice(0, max);

// Lấy các tin mới hơn tin có id = after (không có after thì lấy hết)
async function getMessages(after) {
  const a = String(after || '');
  let start = '-';
  if (/^\d+-\d+$/.test(a)) {
    const [ms, seq] = a.split('-');
    start = `${ms}-${Number(seq) + 1}`;
  }
  const rows = (await redis('XRANGE', KEY, start, '+')) || [];
  const out = [];
  for (const [id, fields] of rows) {
    try { out.push({ id, ...JSON.parse(fields[1]) }); } catch {}
  }
  return out;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!REDIS_URL || !REDIS_TOKEN) {
    return res.status(500).json({ error: 'Chưa kết nối database: vào Vercel → Storage → tạo Upstash Redis → Redeploy.' });
  }
  try {
    let after = req.query.after;

    if (req.method === 'POST') {
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
      const name = clean(body.name, 24);
      const text = clean(body.text, 500);
      if (!name || !text) return res.status(400).json({ error: 'Thiếu tên hoặc nội dung.' });

      // Chống spam đơn giản: mỗi IP tối đa 1 tin / 0.5 giây
      const ip = String(req.headers['x-forwarded-for'] || 'unknown').split(',')[0].trim();
      const ok = await redis('SET', `chat:limit:${ip}`, '1', 'NX', 'PX', '500');
      if (!ok) return res.status(429).json({ error: 'Bạn gửi nhanh quá, chậm lại xíu nha!' });

      const msg = { name, text, uid: clean(body.uid, 40), cid: clean(body.cid, 20) };
      await redis('XADD', KEY, 'MAXLEN', String(MAX_MESSAGES), '*', 'd', JSON.stringify(msg));
      after = body.after;
    } else if (req.method !== 'GET') {
      return res.status(405).json({ error: 'Method not allowed' });
    }

    res.status(200).json({ messages: await getMessages(after) });
  } catch (e) {
    res.status(500).json({ error: 'Lỗi server: ' + e.message });
  }
};
