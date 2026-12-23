// BEATS 254 GLOBAL API: direct artist-to-producer payments with prepaid credits.
// No payment processor is used. Artists pay producers directly by M-Pesa, PayPal.me or card link. The producer
// confirms each payment in their dashboard. Confirming releases a download link and uses 1 credit (KSh 100).
// Producers pay the one-time KSh 1,300 activation and buy credits with M-Pesa codes. The admin checks each code
// against the M-Pesa statement and approves or rejects it in admin.html.
// Records live in Netlify Blobs (store "beats254") and mirror the tables in db/schema.sql.
// License PDFs live in Netlify Blobs (store "beats254-files"). Email: Resend.
//
// Environment, set in Netlify under Functions scope:
//   SITE_URL              https://rainbow-marigold-85a06c.netlify.app (no trailing slash)
//   ADMIN_KEY             a long passphrase for admin.html
//   ADMIN_EMAIL           where payment notices go: eastlawzrecords@gmail.com
//   PLATFORM_PAY_KIND     till | paybill | number (where producers pay BEATS 254 GLOBAL)
//   PLATFORM_PAY_NUMBER   the Till, Paybill or mobile number
//   PLATFORM_PAY_ACCOUNT  Paybill account name (optional)
//   PLATFORM_PAY_NAME     the name producers see, for example G STAR
//   RESEND_API_KEY        from Resend
//   EMAIL_FROM            for example "BEATS 254 GLOBAL <hello@your-verified-domain>"
//   AUCTION_TEST_MINUTES, AUCTION_TEST_PAY_MINUTES   TESTING ONLY. Remove before launch.
// Not used any more: every PAYSTACK_* variable and AUCTION_PAY_HOURS. Delete them from Netlify.

const crypto = require('crypto');
const { connectLambda, getStore } = require('@netlify/blobs');

const SITE = process.env.SITE_URL;
const TRIAL_DAYS = 30;
const INVITE_DAYS = 60;
const ACTIVATION_KES = 1300;
const CREDIT_KES = 100; // 1 credit = KSh 100, the platform's cut per sale. Charged during the trial too.
const MIN_LICENSE_KES = 500;
const DEFAULT_RAISE_KES = 50;
const PAY_HOURS = 12; // a live-bid winner has 12 hours to pay the producer
const DOWNLOAD_HOURS = 72;
const DOWNLOAD_MAX = 5;
const MAX_PDF_BYTES = 4 * 1024 * 1024;
const TERMS = { producers: 'producers-v4', sales: 'sales-v3', bids: 'live-bids-v3' };
const TEST_MINUTES = Number(process.env.AUCTION_TEST_MINUTES) || 0;
const TEST_PAY_MINUTES = Number(process.env.AUCTION_TEST_PAY_MINUTES) || 0;
const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const db = () => getStore('beats254');
const files = () => getStore('beats254-files');

const json = (statusCode, body) => ({ statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const money = n => 'KSh ' + Number(n).toLocaleString('en-KE');
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isEmail = s => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
const isPhone = s => /^(\+?254|0)[17]\d{8}$/.test(s);
const https = s => (/^https:\/\//.test(String(s || '')) ? String(s).slice(0, 500) : '');
const newId = p => (p + Date.now().toString(36) + crypto.randomBytes(3).toString('hex')).toUpperCase();
const secret = () => crypto.randomBytes(32).toString('hex');
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const safeEqual = (a, b) => {
  const A = Buffer.from(String(a));
  const B = Buffer.from(String(b));
  return A.length === B.length && crypto.timingSafeEqual(A, B);
};
const parseBody = e => { try { return JSON.parse(e.body || '{}'); } catch (x) { return null; } };
const isAdmin = e => Boolean(process.env.ADMIN_KEY) && safeEqual(e.headers['x-admin-key'] || '', process.env.ADMIN_KEY);
const mask = n => (String(n || '').trim().charAt(0) || '?') + '***';
const toArrayBuffer = b => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
const pdfName = n => {
  const c = String(n || 'license').replace(/[^A-Za-z0-9 ._-]/g, '').trim().slice(0, 60) || 'license';
  return /\.pdf$/i.test(c) ? c : `${c}.pdf`;
};
const normCode = s => String(s || '').toUpperCase().replace(/[\s-]+/g, '');
const validCode = c => /^[A-Z0-9]{6,20}$/.test(c);
const sellable = (beat, licenseId) =>
  (beat.licenses || []).find(l => l.id === String(licenseId || '') && l.active !== false && l.hasPdf) || null;
const isLiveInvite = i => Boolean(i) && !i.usedAt && i.expiresAt > Date.now();
const inviteLink = token => `${SITE}/?invite=${token}#join`;

// Eligibility. A producer can list and sell during the free trial. After the trial they need an approved
// activation AND at least one credit. Founders are never charged. Uploads stop when the trial ends without activation.
const trialActive = (p, now = Date.now()) => Boolean(p && p.trialEndsAt) && now < p.trialEndsAt;
const canSell = (p, now = Date.now()) => {
  if (!p || p.status !== 'active') return false;
  if (p.founder) return true;
  if (trialActive(p, now)) return true;
  return p.lifetime === true && (p.credits || 0) > 0;
};
const canUpload = (p, now = Date.now()) =>
  Boolean(p) && p.status === 'active' && (p.founder === true || p.lifetime === true || trialActive(p, now));
const owedKes = p => ((p.credits || 0) < 0 ? -(p.credits || 0) * CREDIT_KES : 0);
const hasPayment = p => Boolean(p && p.payment && (p.payment.mpesa || p.payment.paypalMe || p.payment.cardLink));
const methodValue = (p, m) =>
  (m === 'mpesa' ? p.payment?.mpesa?.number : m === 'paypal' ? p.payment?.paypalMe : m === 'card' ? p.payment?.cardLink : '') || '';
const payOptions = p => ({ mpesa: p.payment?.mpesa || null, paypalMe: p.payment?.paypalMe || '', cardLink: p.payment?.cardLink || '' });
const platformInfo = () => ({
  name: process.env.PLATFORM_PAY_NAME || 'BEATS 254 GLOBAL',
  kind: process.env.PLATFORM_PAY_KIND || '',
  number: process.env.PLATFORM_PAY_NUMBER || '',
  account: process.env.PLATFORM_PAY_ACCOUNT || '',
  activationKES: ACTIVATION_KES,
  creditKES: CREDIT_KES,
});

// One sale costs 1 credit in every mode. During the trial the balance may go negative (that is the owed amount).
// Founders pay no platform cut.
function chargeSale(p, order, now = Date.now()) {
  if (p.founder) { order.creditCharged = false; return; }
  const reason = trialActive(p, now) && p.lifetime !== true ? 'trial_sale' : 'sale';
  p.credits = (p.credits || 0) - 1;
  p.ledger = [...(p.ledger || []), { at: now, delta: -1, reason, ref: order.ref }].slice(-200);
  order.creditCharged = true;
  order.creditTrial = reason === 'trial_sale';
}

// Every M-Pesa or PayPal code is used once, across orders and platform payments.
async function claimCode(code, type, id) {
  if (await db().get(`code:${code}`, { type: 'json' })) return false;
  await db().setJSON(`code:${code}`, { type, id, at: Date.now() });
  return true;
}

// Payment details a producer gives artists. At least one method is required.
function cleanPayment(b) {
  const out = {};
  const kind = String(b.mpesaKind || '');
  const number = String(b.mpesaNumber || '').replace(/[\s-]+/g, '');
  if (number) {
    if (!['till', 'paybill', 'number'].includes(kind)) return { error: 'Choose Till, Paybill or mobile number for M-Pesa.' };
    if (kind === 'number' && !isPhone(number)) return { error: 'Enter the M-Pesa mobile number, for example 0712345678.' };
    if (kind !== 'number' && !/^\d{5,7}$/.test(number)) return { error: 'A Till or Paybill number is 5 to 7 digits.' };
    const name = String(b.mpesaName || '').trim().slice(0, 60);
    if (name.length < 2) return { error: 'Enter the name shown on the M-Pesa account.' };
    out.mpesa = { kind, number, account: String(b.mpesaAccount || '').trim().slice(0, 30), name };
  }
  const paypal = String(b.paypalMe || '').trim();
  if (paypal && !/^https:\/\/(www\.)?paypal\.me\/[A-Za-z0-9._-]{2,50}$/.test(paypal)) {
    return { error: 'Enter a PayPal.me link, for example https://paypal.me/yourname.' };
  }
  const card = String(b.cardLink || '').trim();
  if (card && !https(card)) return { error: 'Enter a card payment link that starts with https://.' };
  if (paypal) out.paypalMe = paypal;
  if (card) out.cardLink = https(card);
  if (!out.mpesa && !out.paypalMe && !out.cardLink) return { error: 'Add at least one way for artists to pay you.' };
  return { payment: out };
}

function payText(p) {
  const pay = p.payment || {};
  const parts = [];
  if (pay.mpesa) {
    const m = pay.mpesa;
    const what = m.kind === 'till' ? 'Till' : m.kind === 'paybill' ? 'Paybill' : 'number';
    parts.push(`M-Pesa ${what} ${esc(m.number)}${m.account ? ', account ' + esc(m.account) : ''}, name ${esc(m.name)}`);
  }
  if (pay.paypalMe) parts.push(`PayPal ${esc(pay.paypalMe)}`);
  if (pay.cardLink) parts.push(`card payment link ${esc(pay.cardLink)}`);
  return parts.join('; ') || 'contact the producer';
}

exports.handler = async (event) => {
  connectLambda(event);
  const q = event.queryStringParameters || {};
  const isGet = event.httpMethod === 'GET';
  const isPost = event.httpMethod === 'POST';
  try {
    if (isGet && q.action === 'download') return await download(event);
    if (isGet && q.action === 'platform-info') return json(200, platformInfo());
    if (isGet && q.action === 'invite-info') return await inviteInfo(event);
    if (isGet && q.action === 'live-bids') return await liveBids();
    if (isGet && q.action === 'beats') return await listBeats();
    if (isGet && q.action === 'order-info') return await orderInfo(event);
    if (isGet && q.action === 'me') return await me(event);
    if (isGet && q.action === 'list-invites') return await listInvites(event);
    if (isGet && q.action === 'admin-producers') return await adminProducers(event);
    if (isGet && q.action === 'admin-payments') return await adminPayments(event);
    if (isPost && q.action === 'join') return await join(event);
    if (isPost && q.action === 'login') return await login(event);
    if (isPost && q.action === 'session') return await session(event);
    if (isPost && q.action === 'save-payment-settings') return await savePaymentSettings(event);
    if (isPost && q.action === 'submit-platform-payment') return await submitPlatformPayment(event);
    if (isPost && q.action === 'my-beat') return await myBeat(event);
    if (isPost && q.action === 'add-beat') return await adminAddBeat(event);
    if (isPost && q.action === 'save-license') return await saveLicense(event);
    if (isPost && q.action === 'remove-license') return await removeLicense(event);
    if (isPost && q.action === 'submit-order') return await submitOrder(event);
    if (isPost && q.action === 'confirm-order') return await confirmOrder(event);
    if (isPost && q.action === 'reject-order') return await rejectOrder(event);
    if (isPost && q.action === 'auction-submit') return await auctionSubmit(event);
    if (isPost && q.action === 'bid') return await bid(event);
    if (isPost && q.action === 'create-invite') return await createInvite(event);
    if (isPost && q.action === 'review-payment') return await reviewPayment(event);
    return json(404, { error: 'Not found' });
  } catch (err) {
    console.error(err.message);
    const detail = isAdmin(event) ? String(err.message).slice(0, 300) : undefined;
    return json(500, { error: 'Something went wrong. Please try again.', ...(detail ? { detail } : {}) });
  }
};

// The download link. It checks the token, then redirects to the producer's untagged file or the auction WAV.
async function download(event) {
  const token = String((event.queryStringParameters || {}).token || '');
  const key = token ? `dl:${sha(token)}` : '';
  const rec = key ? await db().get(key, { type: 'json' }) : null;
  const stop = (statusCode, body) => ({ statusCode, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }, body });
  if (!rec || rec.expiresAt < Date.now() || rec.downloads >= rec.maxDownloads) {
    return stop(410, 'This download link has expired or has been used too many times. Ask the producer for a new one.');
  }
  const order = await db().get(`order:${rec.orderRef}`, { type: 'json' });
  if (!order || order.status !== 'released') return stop(410, 'This download is not available.');
  let target = '';
  if (order.kind === 'auction') {
    const a = await db().get(`auction:${order.auctionId}`, { type: 'json' });
    target = a ? a.wavUrl : '';
  } else {
    const beat = await db().get(`beat:${order.beatId}`, { type: 'json' });
    target = beat ? beat.downloadUrl : '';
  }
  if (!target) return stop(404, 'The file link is not available yet. Contact the producer.');
  rec.downloads += 1;
  await db().setJSON(key, rec);
  return { statusCode: 302, headers: { Location: target, 'Cache-Control': 'no-store' }, body: '' };
}

async function inviteInfo(event) {
  const token = String((event.queryStringParameters || {}).token || '');
  const invite = token ? await db().get(`invite:${token}`, { type: 'json' }) : null;
  if (!isLiveInvite(invite)) return json(404, { error: 'That invite link has expired or was already used. Ask for a new one.' });
  return json(200, { stage: invite.stage || '', name: invite.name || '', email: invite.email || '' });
}

// Joining is free. Founders (invite links) never pay. Everyone else gets a 30-day trial.
async function join(event) {
  const b = parseBody(event);
  if (!b) return json(400, { error: 'Bad request.' });
  const name = String(b.name || '').trim();
  const email = String(b.email || '').trim();
  const phone = String(b.phone || '').replace(/\s+/g, '');
  if (name.length < 2) return json(400, { error: 'Enter your producer name.' });
  if (!isEmail(email)) return json(400, { error: 'Enter a valid email address.' });
  if (!isPhone(phone)) return json(400, { error: 'Enter a Kenyan phone number, for example 0712345678.' });
  if (b.agree !== true) return json(400, { error: 'Tick the box to accept the terms.' });
  const pay = cleanPayment(b);
  if (pay.error) return json(400, { error: pay.error });

  const token = String(b.invite || '');
  const invite = token ? await db().get(`invite:${token}`, { type: 'json' }) : null;
  if (token && !isLiveInvite(invite)) return json(400, { error: 'That invite link has expired or was already used. Ask for a new one.' });
  if (invite && invite.email && invite.email.toLowerCase() !== email.toLowerCase()) {
    return json(400, { error: 'This invite is for a different email address.' });
  }
  if (await db().get(`email:${email.toLowerCase()}`, { type: 'json' })) {
    return json(400, { error: 'That email already has a producer account. Sign in on the dashboard page.' });
  }

  const now = Date.now();
  const founder = Boolean(invite);
  const p = {
    id: newId('PROD'), status: 'active',
    name, stage: String(b.stage || (invite && invite.stage) || '').trim().slice(0, 60),
    email, phone, portfolio: https(b.portfolio),
    joinedAt: now, founder, lifetime: founder,
    trialEndsAt: founder ? null : now + TRIAL_DAYS * DAY,
    credits: 0, ledger: [], payment: pay.payment,
    terms: TERMS.producers, termsAgreedAt: now,
  };
  await db().setJSON(`producer:${p.id}`, p);
  await db().setJSON(`email:${email.toLowerCase()}`, { producerId: p.id });
  if (invite) await db().setJSON(`invite:${token}`, { ...invite, usedAt: now, producerId: p.id });
  try {
    await welcome(p);
  } catch (err) {
    console.error('Welcome email failed', err.message);
  }
  return json(200, { ok: true, session: await issueSession(p.id) });
}

async function issueSession(producerId) {
  const s = secret();
  await db().setJSON(`session:${sha(s)}`, { producerId, exp: Date.now() + 30 * DAY });
  return s;
}

async function loginLink(producerId) {
  const t = secret();
  await db().setJSON(`login:${sha(t)}`, { producerId, exp: Date.now() + 60 * MINUTE });
  return `${SITE}/dashboard.html?token=${t}`;
}

// Always answers the same way, so the form cannot reveal which emails belong to producers.
async function login(event) {
  const b = parseBody(event) || {};
  const email = String(b.email || '').trim().toLowerCase();
  if (isEmail(email)) {
    const idx = await db().get(`email:${email}`, { type: 'json' });
    const p = idx ? await db().get(`producer:${idx.producerId}`, { type: 'json' }) : null;
    if (p && p.status === 'active') {
      const link = await loginLink(p.id);
      await sendEmail(p.email, 'Sign in to your BEATS 254 GLOBAL dashboard',
        `<p><a href="${link}">Sign in to your dashboard</a></p><p>This link works once and expires in 60 minutes.</p>`);
    }
  }
  return json(200, { ok: true });
}

async function session(event) {
  const b = parseBody(event) || {};
  const t = String(b.token || '');
  const pending = t ? await db().get(`login:${sha(t)}`, { type: 'json' }) : null;
  if (!pending || pending.exp < Date.now()) return json(401, { error: 'That sign-in link has expired. Enter your email for a new one.' });
  await db().delete(`login:${sha(t)}`);
  return json(200, { session: await issueSession(pending.producerId) });
}

async function producerFrom(event) {
  const h = event.headers.authorization || event.headers.Authorization || '';
  const t = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!t) return null;
  const s = await db().get(`session:${sha(t)}`, { type: 'json' });
  return s && s.exp > Date.now() ? s.producerId : null;
}

async function savePaymentSettings(event) {
  const pid = await producerFrom(event);
  if (!pid) return json(401, { error: 'Sign in first.' });
  const cleaned = cleanPayment(parseBody(event) || {});
  if (cleaned.error) return json(400, { error: cleaned.error });
  const p = await db().get(`producer:${pid}`, { type: 'json' });
  if (!p) return json(404, { error: 'Producer not found.' });
  p.payment = cleaned.payment;
  await db().setJSON(`producer:${pid}`, p);
  return json(200, { ok: true });
}

// The producer reports an M-Pesa payment: the one-time activation, or a credit top-up. The admin approves it.
async function submitPlatformPayment(event) {
  const pid = await producerFrom(event);
  if (!pid) return json(401, { error: 'Sign in first.' });
  const p = await db().get(`producer:${pid}`, { type: 'json' });
  if (!p) return json(404, { error: 'Producer not found.' });
  const b = parseBody(event) || {};
  const code = normCode(b.mpesaCode);
  if (!validCode(code)) return json(400, { error: 'Enter the M-Pesa transaction code exactly as it appears in your M-Pesa message.' });
  let kind = '';
  let amountKES = 0;
  let credits = 0;
  if (b.kind === 'activation') {
    if (p.founder || p.lifetime) return json(400, { error: 'Your account is already activated.' });
    kind = 'activation';
    amountKES = ACTIVATION_KES;
  } else if (b.kind === 'credits') {
    if (p.founder) return json(400, { error: 'Founder accounts do not buy credits.' });
    const amt = Math.round(Number(b.amountKES));
    if (!(amt >= CREDIT_KES) || amt % CREDIT_KES !== 0 || amt > 100000) {
      return json(400, { error: 'Credits come in multiples of KSh 100, from KSh 100 to KSh 100,000.' });
    }
    kind = 'credits';
    amountKES = amt;
    credits = amt / CREDIT_KES;
  } else {
    return json(400, { error: 'Choose activation or credits.' });
  }
  const id = newId('PAY');
  if (!(await claimCode(code, 'platform', id))) return json(409, { error: 'That M-Pesa code was already submitted.' });
  const pay = { id, producerId: pid, kind, amountKES, credits, mpesaCode: code, status: 'pending', createdAt: Date.now() };
  await db().setJSON(`payment:${id}`, pay);
  await notifyAdmin(`New ${kind} payment to check`,
    `<p>${esc(p.stage || p.name)} (${esc(p.email)}) reports ${money(amountKES)} for ${kind === 'activation' ? 'activation' : credits + ' credits'}.</p>
     <p>M-Pesa code: <strong>${esc(code)}</strong></p>
     <p>Check it against your M-Pesa statement, then approve or reject it in admin.html.</p>`);
  return json(200, { ok: true, payment: pay });
}

// The producer's dashboard: status, trial, credits, payment details, beats and licenses, orders to confirm,
// released sales, platform payments and live bids.
async function me(event) {
  const pid = await producerFrom(event);
  if (!pid) return json(401, { error: 'Sign in first.' });
  const p = await db().get(`producer:${pid}`, { type: 'json' });
  if (!p) return json(404, { error: 'Producer not found.' });
  const now = Date.now();
  const beats = await producerBeats(pid);
  const titles = new Map(beats.map(x => [x.id, x.title]));
  const { blobs: orderKeys } = await db().list({ prefix: 'order:' });
  const pending = [];
  const sales = [];
  for (const k of orderKeys) {
    const o = await db().get(k.key, { type: 'json' });
    if (!o || o.producerId !== pid) continue;
    const row = {
      ref: o.ref, kind: o.kind, beat: titles.get(o.beatId) || 'Beat', license: o.licenseName, amount: o.amount,
      buyerEmail: o.buyerEmail, buyerName: o.buyerName, method: o.method || '', paymentCode: o.paymentCode || '',
      submittedAt: o.submittedAt || null, releasedAt: o.releasedAt || null,
    };
    if (o.status === 'pending_confirmation') pending.push(row);
    if (o.status === 'released') {
      const fee = o.creditCharged ? CREDIT_KES : 0;
      sales.push({ ...row, fee, yourShare: o.amount - fee });
    }
  }
  sales.sort((a, b) => (b.releasedAt || 0) - (a.releasedAt || 0));
  pending.sort((a, b) => (a.submittedAt || 0) - (b.submittedAt || 0));

  const { blobs: payKeys } = await db().list({ prefix: 'payment:' });
  const payments = [];
  for (const k of payKeys) {
    const x = await db().get(k.key, { type: 'json' });
    if (x && x.producerId === pid) payments.push(x);
  }
  payments.sort((a, b) => b.createdAt - a.createdAt);

  const { blobs: auctionKeys } = await db().list({ prefix: 'auction:' });
  const auctions = [];
  for (const k of auctionKeys) {
    const a = await db().get(k.key, { type: 'json' });
    if (!a || a.producerId !== pid) continue;
    const bids = await auctionBids(a.id);
    auctions.push({
      id: a.id, beatTitle: titles.get(a.beatId) || 'Beat', status: a.status, startBid: a.startBid, endsAt: a.endsAt,
      bidCount: bids.length, highest: bids[0] ? bids[0].amount : null,
      winner: a.winner ? a.winner.name : null, winningAmount: a.winner ? a.winner.amount : null,
    });
  }

  return json(200, {
    producer: {
      name: p.name, stage: p.stage, email: p.email, status: p.status,
      founder: p.founder === true, lifetime: p.lifetime === true,
      trialEndsAt: p.trialEndsAt || null,
      trialDaysLeft: p.trialEndsAt ? Math.max(0, Math.ceil((p.trialEndsAt - now) / DAY)) : null,
      credits: p.credits || 0, owedKes: owedKes(p),
      canSell: canSell(p, now), canUpload: canUpload(p, now),
      payment: p.payment || {}, ledger: (p.ledger || []).slice(-20),
    },
    platform: platformInfo(),
    beats: beats.map(beatView),
    pending, sales, payments, auctions,
    totals: { sales: sales.length, yourShare: sales.reduce((s, x) => s + x.yourShare, 0) },
  });
}

function beatView(b) {
  return {
    id: b.id, title: b.title, genre: b.genre, bpm: b.bpm, key: b.key,
    hasFile: Boolean(b.downloadUrl), auctionId: b.auctionId || null,
    licenses: (b.licenses || []).map(l => ({
      id: l.id, name: l.name, price: l.price, description: l.description || '',
      active: l.active !== false, hasPdf: Boolean(l.hasPdf), pdfName: l.pdfName || '',
    })),
  };
}

async function producerBeats(pid) {
  const { blobs } = await db().list({ prefix: 'beat:' });
  const out = [];
  for (const k of blobs) {
    const b = await db().get(k.key, { type: 'json' });
    if (b && b.producerId === pid) out.push(b);
  }
  return out;
}

async function myBeat(event) {
  const pid = await producerFrom(event);
  if (!pid) return json(401, { error: 'Sign in first.' });
  return saveBeat(parseBody(event), pid);
}

async function adminAddBeat(event) {
  if (!isAdmin(event)) return json(401, { error: 'Not allowed.' });
  const b = parseBody(event);
  return saveBeat(b, b && b.producerId);
}

async function saveBeat(b, producerId) {
  if (!b || !b.title) return json(400, { error: 'Add a title for the beat.' });
  const p = await db().get(`producer:${producerId}`, { type: 'json' });
  if (!p || p.status !== 'active') return json(400, { error: 'Your producer account is not active yet.' });
  if (!canUpload(p)) return json(403, { error: 'Your free trial has ended. Pay the activation fee in Payments to add beats again.' });
  const licenses = (Array.isArray(b.licenses) ? b.licenses : [])
    .map(l => ({
      id: String(l.id || ''), name: String(l.name || '').slice(0, 60), price: Math.round(Number(l.price)),
      description: String(l.description || '').slice(0, 400), active: true, hasPdf: false,
    }))
    .filter(l => l.id && l.name && l.price > 0);
  if (!licenses.length) return json(400, { error: 'Add a price for at least one license.' });
  if (licenses.some(l => l.price < MIN_LICENSE_KES)) return json(400, { error: `Each license must cost at least ${money(MIN_LICENSE_KES)}.` });
  const downloadUrl = https(b.downloadUrl);
  if (!downloadUrl) return json(400, { error: 'Add the https link to the untagged full file. Buyers get it after you confirm their payment.' });

  let auction = null;
  if (b.auction && b.auction.startBid) {
    const x = b.auction;
    const startBid = Math.round(Number(x.startBid));
    const increment = Math.round(Number(x.increment)) || DEFAULT_RAISE_KES;
    const wavUrl = https(x.wavUrl);
    const endDate = String(x.endDate || '');
    let endsAt = NaN;
    if (TEST_MINUTES) endsAt = Date.now() + TEST_MINUTES * MINUTE;
    else if (/^\d{4}-\d{2}-\d{2}$/.test(endDate)) endsAt = Date.parse(`${endDate}T21:00:00Z`); // midnight Nairobi, end of that date
    if (!(startBid >= MIN_LICENSE_KES)) return json(400, { error: `The opening bid must be at least ${money(MIN_LICENSE_KES)}.` });
    if (!(increment >= 10)) return json(400, { error: 'The minimum raise must be at least KSh 10.' });
    if (!wavUrl) return json(400, { error: 'Add the https link to the WAV file the winner receives.' });
    if (!Number.isFinite(endsAt) || (!TEST_MINUTES && endsAt < Date.now() + HOUR)) {
      return json(400, { error: 'Pick a closing date at least a day ahead. Bids close at midnight at the end of that date, Nairobi time.' });
    }
    auction = { startBid, increment, wavUrl, endsAt, endDate };
  }

  const beat = {
    id: newId('BEAT'), status: 'live', producerId,
    title: String(b.title).slice(0, 120), genre: String(b.genre || '').slice(0, 40),
    bpm: Math.round(Number(b.bpm)) || 0, key: String(b.key || '').slice(0, 30), mood: String(b.mood || '').slice(0, 30),
    tags: Array.isArray(b.tags) ? b.tags.map(t => String(t).slice(0, 24)).slice(0, 10) : [],
    cover: https(b.cover), preview: https(b.preview), downloadUrl,
    licenses, auctionId: auction ? newId('AUCT') : null, createdAt: Date.now(),
  };
  await db().setJSON(`beat:${beat.id}`, beat);
  if (auction) {
    await db().setJSON(`auction:${beat.auctionId}`, {
      id: beat.auctionId, beatId: beat.id, producerId, status: 'open',
      startBid: auction.startBid, increment: auction.increment, endsAt: auction.endsAt, endDate: auction.endDate,
      wavUrl: auction.wavUrl, createdAt: Date.now(), tried: [], offer: null, winner: null, bidCount: 0, closedAt: null,
    });
  }
  return json(200, { id: beat.id, auctionId: beat.auctionId });
}

// A producer adds a license to one of their beats, or updates one. A PDF is required for a new license.
async function saveLicense(event) {
  const pid = await producerFrom(event);
  if (!pid) return json(401, { error: 'Sign in first.' });
  const b = parseBody(event);
  if (!b) return json(400, { error: 'Bad request.' });
  const beat = await db().get(`beat:${String(b.beatId || '')}`, { type: 'json' });
  if (!beat || beat.producerId !== pid) return json(404, { error: 'Beat not found.' });
  const licenses = [...(beat.licenses || [])];
  const licenseId = String(b.licenseId || '');
  const existing = licenseId ? licenses.find(l => l.id === licenseId) : null;
  if (licenseId && !existing) return json(404, { error: 'That license is not on this beat.' });
  const name = String(b.name || '').trim().slice(0, 60);
  const price = Math.round(Number(b.price));
  const description = String(b.description || '').trim().slice(0, 400);
  if (!name) return json(400, { error: 'Name the license, for example Lease or Exclusive.' });
  if (!(price >= MIN_LICENSE_KES)) return json(400, { error: `The price must be at least ${money(MIN_LICENSE_KES)}.` });

  let pdf = null;
  if (b.pdf) {
    pdf = Buffer.from(String(b.pdf), 'base64');
    if (pdf.length > MAX_PDF_BYTES) return json(400, { error: 'The PDF is larger than 4 MB. Save a smaller copy and try again.' });
    if (pdf.subarray(0, 4).toString('latin1') !== '%PDF') return json(400, { error: 'Upload a PDF file.' });
  }
  const hadPdf = Boolean(existing && existing.hasPdf);
  if (!pdf && !hadPdf) return json(400, { error: 'Upload the license PDF. Buyers receive it with their download.' });

  const id = existing ? existing.id : newId('LIC');
  if (pdf) await files().set(`license:${beat.id}:${id}`, toArrayBuffer(pdf));
  const record = {
    id, name, price, description, active: true,
    hasPdf: Boolean(pdf) || hadPdf,
    pdfName: pdf ? pdfName(b.pdfName) : (existing ? existing.pdfName : ''),
  };
  beat.licenses = existing ? licenses.map(l => (l.id === id ? record : l)) : [...licenses, record];
  await db().setJSON(`beat:${beat.id}`, beat);
  return json(200, { ok: true, license: record });
}

async function removeLicense(event) {
  const pid = await producerFrom(event);
  if (!pid) return json(401, { error: 'Sign in first.' });
  const b = parseBody(event) || {};
  const beat = await db().get(`beat:${String(b.beatId || '')}`, { type: 'json' });
  if (!beat || beat.producerId !== pid) return json(404, { error: 'Beat not found.' });
  const licenseId = String(b.licenseId || '');
  if (!(beat.licenses || []).some(l => l.id === licenseId)) return json(404, { error: 'That license is not on this beat.' });
  beat.licenses = beat.licenses.map(l => (l.id === licenseId ? { ...l, active: false } : l));
  await db().setJSON(`beat:${beat.id}`, beat);
  return json(200, { ok: true });
}

// The public catalogue. A beat appears only when its producer can sell, has a payment method, and has a licence
// with a PDF. The producer's payment details are shown, because artists pay them directly.
async function listBeats() {
  const { blobs } = await db().list({ prefix: 'beat:' });
  const out = [];
  for (const item of blobs) {
    const beat = await db().get(item.key, { type: 'json' });
    if (!beat || beat.status !== 'live') continue;
    const p = await db().get(`producer:${beat.producerId}`, { type: 'json' });
    if (!canSell(p) || !hasPayment(p)) continue;
    const licenses = (beat.licenses || [])
      .filter(l => l.active !== false && l.hasPdf)
      .map(l => ({ id: l.id, name: l.name, price: l.price, description: l.description || '' }));
    if (!licenses.length) continue;
    out.push({
      id: beat.id, title: beat.title, genre: beat.genre, bpm: beat.bpm, key: beat.key, mood: beat.mood,
      tags: beat.tags, cover: beat.cover, preview: beat.preview,
      producer: p.stage || p.name, payment: payOptions(p), licenses,
    });
  }
  return json(200, { beats: out });
}

// An artist submits the payment code for a beat they paid the producer for directly. The producer confirms it.
async function submitOrder(event) {
  const b = parseBody(event) || {};
  const email = String(b.email || '').trim();
  const name = String(b.name || '').trim().slice(0, 60);
  const method = ['mpesa', 'paypal', 'card'].includes(b.method) ? b.method : '';
  const code = normCode(b.paymentCode);
  if (!isEmail(email)) return json(400, { error: 'Enter a valid email address. Your download link goes there.' });
  if (name.length < 2) return json(400, { error: 'Enter your name.' });
  if (b.agree !== true) return json(400, { error: 'Tick the box to accept the terms and the license.' });
  if (!method) return json(400, { error: 'Choose how you paid: M-Pesa, PayPal or card.' });
  if (!validCode(code)) return json(400, { error: 'Enter the payment code from your M-Pesa message or PayPal receipt.' });
  const beat = await db().get(`beat:${String(b.beatId || '')}`, { type: 'json' });
  const p = beat ? await db().get(`producer:${beat.producerId}`, { type: 'json' }) : null;
  if (!beat || beat.status !== 'live' || !canSell(p) || !hasPayment(p)) {
    return json(404, { error: 'That beat is not available right now.' });
  }
  const license = sellable(beat, b.licenseId);
  if (!license) return json(400, { error: 'Choose a license that is for sale.' });
  if (!methodValue(p, method)) return json(400, { error: 'This producer has not set up that payment method.' });
  const now = Date.now();
  const ref = newId('ORD');
  if (!(await claimCode(code, 'order', ref))) {
    return json(409, { error: 'That payment code was already used. Check the code, or contact us.' });
  }
  const order = {
    ref, kind: 'sale', status: 'pending_confirmation', producerId: p.id, beatId: beat.id,
    licenseId: license.id, licenseName: license.name, amount: license.price,
    buyerEmail: email, buyerName: name, method, paymentCode: code,
    terms: TERMS.sales, agreedAt: now, submittedAt: now, createdAt: now, creditCharged: false,
  };
  await db().setJSON(`order:${ref}`, order);
  await sendEmail(p.email, `Confirm payment: ${beat.title}`,
    `<p>An artist says they paid you directly for <strong>${esc(beat.title)}</strong> (${esc(license.name)}, ${money(license.price)}).</p>
     <p>Buyer: ${esc(name)}, ${esc(email)}. Method: ${esc(method)}. Code: <strong>${esc(code)}</strong>.</p>
     <p>Check it on your ${method === 'mpesa' ? 'M-Pesa statement' : method === 'paypal' ? 'PayPal account' : 'card payment record'}, then confirm it in your dashboard.${p.founder ? '' : ' Confirming releases the download and uses 1 credit (KSh 100).'}</p>
     <p><a href="${SITE}/dashboard.html">Open your dashboard</a></p>`);
  await sendEmail(email, `We have your payment code: ${beat.title}`,
    `<p>We have your ${esc(license.name)} payment code (${esc(code)}) for <strong>${esc(beat.title)}</strong>, ${money(license.price)}.</p>
     <p>${esc(p.stage || p.name)} confirms the payment. Then your download link and license arrive by email.</p>
     <p>Reference: ${esc(ref)}</p>`);
  return json(200, { ok: true, orderRef: ref, message: 'Payment code received. The producer will confirm it, and your download link will arrive by email.' });
}

// The producer confirms a payment. Confirming needs an eligible account. It releases the download and uses 1 credit.
async function confirmOrder(event) {
  const pid = await producerFrom(event);
  if (!pid) return json(401, { error: 'Sign in first.' });
  const b = parseBody(event) || {};
  const order = await db().get(`order:${String(b.orderRef || '')}`, { type: 'json' });
  if (!order || order.producerId !== pid) return json(404, { error: 'Order not found.' });
  if (order.status !== 'pending_confirmation') return json(400, { error: 'This order is not waiting for confirmation.' });
  const p = await db().get(`producer:${pid}`, { type: 'json' });
  if (!canSell(p)) {
    return json(403, { error: 'Top up your credits or activate your account before you release a download. See Payments.' });
  }
  const now = Date.now();
  chargeSale(p, order, now);
  order.status = 'released';
  order.confirmedAt = now;
  order.releasedAt = now;
  const token = secret();
  await db().setJSON(`dl:${sha(token)}`, { orderRef: order.ref, expiresAt: now + DOWNLOAD_HOURS * HOUR, maxDownloads: DOWNLOAD_MAX, downloads: 0 });
  await db().setJSON(`order:${order.ref}`, order);
  await db().setJSON(`producer:${pid}`, p);
  const beat = await db().get(`beat:${order.beatId}`, { type: 'json' });
  if (order.kind === 'auction') {
    const a = await db().get(`auction:${order.auctionId}`, { type: 'json' });
    if (a) {
      a.status = 'sold';
      a.winner = { name: order.buyerName, email: order.buyerEmail, amount: order.amount, paidAt: now };
      a.offer = null;
      await db().setJSON(`auction:${a.id}`, a);
    }
  }
  const link = `${SITE}/.netlify/functions/api?action=download&token=${token}`;
  const attachments = order.kind === 'sale' && beat ? await licenseAttachment(beat, order.licenseId) : null;
  await sendEmail(order.buyerEmail, `Your download: ${beat ? beat.title : 'your beat'}`,
    `<p>${esc(p.stage || p.name)} confirmed your payment of ${money(order.amount)}.</p>
     <p><a href="${link}">Download your ${order.kind === 'auction' ? 'WAV' : 'files'}</a></p>
     <p>The link works for ${DOWNLOAD_HOURS} hours and up to ${DOWNLOAD_MAX} downloads.</p>
     ${attachments ? '<p>Your license is attached as a PDF. It sets out what you may do with the beat.</p>' : ''}
     <p>Reference: ${esc(order.ref)}</p>`, attachments);
  return json(200, { ok: true, credits: p.credits, owedKes: owedKes(p) });
}

// The producer did not receive the payment. A live-bid order passes to the next bidder.
async function rejectOrder(event) {
  const pid = await producerFrom(event);
  if (!pid) return json(401, { error: 'Sign in first.' });
  const b = parseBody(event) || {};
  const order = await db().get(`order:${String(b.orderRef || '')}`, { type: 'json' });
  if (!order || order.producerId !== pid) return json(404, { error: 'Order not found.' });
  if (order.status !== 'pending_confirmation') return json(400, { error: 'This order is not waiting for confirmation.' });
  order.status = 'rejected';
  order.rejectedAt = Date.now();
  order.rejectReason = String(b.reason || '').slice(0, 200);
  await db().setJSON(`order:${order.ref}`, order);
  const beat = await db().get(`beat:${order.beatId}`, { type: 'json' });
  const p = await db().get(`producer:${pid}`, { type: 'json' });
  await sendEmail(order.buyerEmail, `Payment not confirmed: ${beat ? beat.title : 'beat'}`,
    `<p>${esc(p ? (p.stage || p.name) : 'The producer')} could not confirm your payment code (${esc(order.paymentCode)}).</p>
     <p>Contact the producer to sort it out.</p>`);
  if (order.kind === 'auction') {
    const a = await db().get(`auction:${order.auctionId}`, { type: 'json' });
    if (a && a.status === 'pending-payment') await offerNext(a);
  }
  return json(200, { ok: true });
}

// A live-bid winner opens the link from their email and sees how to pay the producer.
async function orderInfo(event) {
  const token = String((event.queryStringParameters || {}).token || '');
  const pg = token ? await db().get(`ot:${sha(token)}`, { type: 'json' }) : null;
  const order = pg ? await db().get(`order:${pg.orderRef}`, { type: 'json' }) : null;
  if (!order) return json(404, { error: 'This payment link is not valid.' });
  const beat = await db().get(`beat:${order.beatId}`, { type: 'json' });
  const p = await db().get(`producer:${order.producerId}`, { type: 'json' });
  return json(200, {
    status: order.status, amount: order.amount,
    beatTitle: beat ? beat.title : 'Beat',
    producerName: p ? (p.stage || p.name) : 'the producer',
    payment: p ? payOptions(p) : {},
    expiresAt: order.expiresAt,
    submittable: order.status === 'awaiting_payment' && order.expiresAt > Date.now(),
  });
}

// The live-bid winner submits their payment code, from the link in the email.
async function auctionSubmit(event) {
  const b = parseBody(event) || {};
  const token = String(b.token || '');
  const pg = token ? await db().get(`ot:${sha(token)}`, { type: 'json' }) : null;
  const order = pg ? await db().get(`order:${pg.orderRef}`, { type: 'json' }) : null;
  if (!order) return json(404, { error: 'This payment link is not valid.' });
  if (order.status !== 'awaiting_payment') return json(400, { error: 'This offer is no longer waiting for a payment code.' });
  if (order.expiresAt < Date.now()) return json(400, { error: 'The payment window has closed.' });
  const method = ['mpesa', 'paypal', 'card'].includes(b.method) ? b.method : '';
  if (!method) return json(400, { error: 'Choose how you paid.' });
  const code = normCode(b.paymentCode);
  if (!validCode(code)) return json(400, { error: 'Enter the payment code from your receipt.' });
  const p = await db().get(`producer:${order.producerId}`, { type: 'json' });
  if (!p || !methodValue(p, method)) return json(400, { error: 'The producer has not set up that payment method.' });
  if (!(await claimCode(code, 'order', order.ref))) return json(409, { error: 'That payment code was already used.' });
  order.status = 'pending_confirmation';
  order.method = method;
  order.paymentCode = code;
  order.submittedAt = Date.now();
  await db().setJSON(`order:${order.ref}`, order);
  await sendEmail(p.email, `Confirm payment: live bid ${order.ref}`,
    `<p>The live-bid winner says they paid you ${money(order.amount)} directly.</p>
     <p>Buyer: ${esc(order.buyerName)}, ${esc(order.buyerEmail)}. Method: ${esc(method)}. Code: <strong>${esc(code)}</strong>.</p>
     <p>Check it, then confirm it in your dashboard. Confirming releases the WAV and uses 1 credit (KSh 100).</p>
     <p><a href="${SITE}/dashboard.html">Open your dashboard</a></p>`);
  return json(200, { ok: true, message: 'Payment code received. The producer will confirm it, and your WAV link will arrive by email.' });
}

// Bids are free. Nothing is charged. A bid must be accepted as binding.
async function bid(event) {
  const b = parseBody(event);
  if (!b) return json(400, { error: 'Bad request.' });
  const a = await db().get(`auction:${String(b.auctionId || '')}`, { type: 'json' });
  if (!a || a.status !== 'open' || Date.now() >= a.endsAt) return json(400, { error: 'Bidding is closed on this beat.' });
  const name = String(b.name || '').trim().slice(0, 40);
  const email = String(b.email || '').trim();
  const amount = Math.round(Number(b.amount));
  if (name.length < 2) return json(400, { error: 'Enter the name you want shown on the bid list.' });
  if (!isEmail(email)) return json(400, { error: 'Enter a valid email address. We email you if you win.' });
  if (b.agree !== true) return json(400, { error: 'Tick the box to confirm that your bid is binding and that you accept the live bid terms.' });
  const p = await db().get(`producer:${a.producerId}`, { type: 'json' });
  if (!canSell(p)) return json(400, { error: 'This producer is not selling right now.' });
  if (p.email.toLowerCase() === email.toLowerCase()) return json(400, { error: 'Producers cannot bid on their own beats.' });
  const bids = await auctionBids(a.id);
  const top = bids[0] || null;
  const min = top ? top.amount + a.increment : a.startBid;
  if (!Number.isFinite(amount) || amount < min) return json(400, { error: `Your bid must be at least ${money(min)}.` });
  const now = Date.now();
  await db().setJSON(`bid:${a.id}:${String(now).padStart(15, '0')}:${crypto.randomBytes(3).toString('hex')}`,
    { amount, name, email, createdAt: now, terms: TERMS.bids, agreedAt: now });
  if (top && top.email.toLowerCase() !== email.toLowerCase()) {
    const beat = await db().get(`beat:${a.beatId}`, { type: 'json' });
    const title = beat ? beat.title : 'a beat';
    try {
      await sendEmail(top.email, `You have been outbid: ${title}`,
        `<p>Someone bid <strong>${money(amount)}</strong> on <strong>${esc(title)}</strong>, which is now the highest bid.</p>
         <p>Bid again before midnight, Nairobi time: <a href="${SITE}/live-bids.html">${SITE}/live-bids.html</a></p>`);
    } catch (err) {
      console.error('Outbid email failed', err.message);
    }
  }
  return json(200, { ok: true, highest: amount, minNext: amount + a.increment });
}

async function auctionBids(auctionId) {
  const { blobs } = await db().list({ prefix: `bid:${auctionId}:` });
  const bids = [];
  for (const k of blobs) {
    const b = await db().get(k.key, { type: 'json' });
    if (b) bids.push(b);
  }
  return bids.sort((x, y) => y.amount - x.amount || x.createdAt - y.createdAt);
}

function resultText(a) {
  if (a.status === 'sold') return `Sold for ${money(a.winner.amount)}`;
  if (a.status === 'pending-payment') return 'Closed. The top bidder has a payment window';
  if (a.status === 'ended') return a.bidCount ? 'Closed. No winner paid' : 'Closed with no bids';
  return 'Closing now';
}

// Public view: amounts and masked names only.
async function liveBids() {
  const now = Date.now();
  const { blobs } = await db().list({ prefix: 'auction:' });
  const open = [];
  const closed = [];
  for (const k of blobs) {
    const a = await db().get(k.key, { type: 'json' });
    if (!a) continue;
    const beat = await db().get(`beat:${a.beatId}`, { type: 'json' });
    const p = await db().get(`producer:${a.producerId}`, { type: 'json' });
    if (!beat || !canSell(p)) continue;
    const info = { id: a.id, beatTitle: beat.title, cover: beat.cover || '', producer: p.stage || p.name };
    if (a.status === 'open' && now < a.endsAt) {
      const bids = await auctionBids(a.id);
      open.push({
        ...info, startBid: a.startBid, increment: a.increment, endsAt: a.endsAt, bidCount: bids.length,
        highest: bids[0] ? bids[0].amount : null,
        minNext: bids[0] ? bids[0].amount + a.increment : a.startBid,
        recent: bids.slice(0, 8).map(x => ({ amount: x.amount, name: mask(x.name), at: x.createdAt })),
      });
    } else if (now - (a.closedAt || a.endsAt) < 2 * DAY) {
      closed.push({ ...info, result: resultText(a), closedAt: a.closedAt || a.endsAt });
    }
  }
  open.sort((x, y) => x.endsAt - y.endsAt);
  closed.sort((x, y) => y.closedAt - x.closedAt);
  return json(200, { open, closed });
}

// Runs every 5 minutes (netlify.toml) and is safe to repeat. Closes live bids at midnight, offers the top
// bidder the producer's payment details, and passes unpaid offers on.
async function closeDueAuctions() {
  const now = Date.now();
  const { blobs } = await db().list({ prefix: 'auction:' });
  for (const k of blobs) {
    const a = await db().get(k.key, { type: 'json' });
    if (!a) continue;
    try {
      if (a.status === 'open' && now >= a.endsAt) {
        a.bidCount = (await auctionBids(a.id)).length;
        a.tried = [];
        await offerNext(a);
      } else if (a.status === 'pending-payment' && a.offer && now >= a.offer.expiresAt) {
        const o = await db().get(`order:${a.offer.orderRef}`, { type: 'json' });
        if (o && o.status === 'awaiting_payment') {
          o.status = 'expired';
          await db().setJSON(`order:${o.ref}`, o);
          await passOffer(a);
        }
      }
    } catch (err) {
      console.error('Live bid check failed', a.id, err.message);
    }
  }
  return true;
}

async function offerNext(a) {
  const bids = await auctionBids(a.id);
  const pick = bids.find(x => !(a.tried || []).includes(x.email.toLowerCase()));
  const outcome = pick ? await makeOffer(a, pick) : 'ended';
  if (outcome === 'ended') {
    a.status = 'ended';
    a.offer = null;
    a.closedAt = a.closedAt || Date.now();
    await db().setJSON(`auction:${a.id}`, a);
  }
}

// Creates the winner's order and a single-use page link. Returns 'offered', or 'ended' if the producer cannot sell.
async function makeOffer(a, pick) {
  const beat = await db().get(`beat:${a.beatId}`, { type: 'json' });
  const p = await db().get(`producer:${a.producerId}`, { type: 'json' });
  if (!beat || !canSell(p) || !hasPayment(p)) return 'ended';
  const now = Date.now();
  const payMs = TEST_PAY_MINUTES ? TEST_PAY_MINUTES * MINUTE : PAY_HOURS * HOUR;
  const ref = newId('ORD');
  const order = {
    ref, kind: 'auction', status: 'awaiting_payment', producerId: p.id, beatId: beat.id, auctionId: a.id,
    licenseName: 'WAV auction', amount: pick.amount, buyerEmail: pick.email, buyerName: pick.name,
    expiresAt: now + payMs, createdAt: now, creditCharged: false, terms: TERMS.bids,
  };
  await db().setJSON(`order:${ref}`, order);
  const token = secret();
  await db().setJSON(`ot:${sha(token)}`, { orderRef: ref, expiresAt: order.expiresAt });
  a.status = 'pending-payment';
  a.closedAt = a.closedAt || now;
  a.tried = [...(a.tried || []), pick.email.toLowerCase()];
  a.offer = { orderRef: ref, email: pick.email, name: pick.name, amount: pick.amount, expiresAt: order.expiresAt };
  await db().setJSON(`auction:${a.id}`, a);
  const win = TEST_PAY_MINUTES ? `${TEST_PAY_MINUTES} minutes (test setting)` : `${PAY_HOURS} hours`;
  await sendEmail(pick.email, `You are the top bid: ${beat.title}`,
    `<p>Your bid of <strong>${money(pick.amount)}</strong> for <strong>${esc(beat.title)}</strong> was the highest at midnight.</p>
     <p>Pay ${esc(p.stage || p.name)} directly: ${payText(p)}.</p>
     <p>Then submit your payment code at <a href="${SITE}/order.html?token=${token}">${SITE}/order.html</a> within ${win}.</p>
     <p>If you do not, the offer moves to the next bidder. After the producer confirms your payment, your WAV link arrives by email.</p>`);
  return 'offered';
}

async function passOffer(a) {
  const beat = await db().get(`beat:${a.beatId}`, { type: 'json' });
  await sendEmail(a.offer.email, `Payment window closed: ${beat ? beat.title : 'beat'}`,
    '<p>The payment window for this WAV has closed, so the offer has moved to the next highest bidder.</p>');
  await offerNext(a);
}

async function welcome(p) {
  const link = await loginLink(p.id);
  const intro = p.founder
    ? 'Your founding producer account is free for good. There is no activation fee and no credit charge.'
    : `Your ${TRIAL_DAYS}-day free trial runs until ${new Date(p.trialEndsAt).toLocaleDateString('en-KE')}. Sales are open during the trial, and each sale counts 1 credit (KSh 100). Top up before you sell after the trial.`;
  await sendEmail(p.email, 'Welcome to BEATS 254 GLOBAL', `
    <p>Welcome, ${esc(p.stage || p.name)}.</p>
    <p>${intro}</p>
    <p>Artists pay you directly: ${payText(p)}.</p>
    <p>When an artist pays, confirm it in your dashboard to release their download. Add a PDF for each license before it can be sold.</p>
    <p><a href="${link}">Open your dashboard</a></p>
    <p>This sign-in link works once and expires in 60 minutes.</p>`);
}

// An admin approves or rejects an M-Pesa code. Approving an activation sets the account lifetime; approving
// credits adds them to the balance. The producer is emailed either way.
async function reviewPayment(event) {
  if (!isAdmin(event)) return json(401, { error: 'Not allowed.' });
  const b = parseBody(event) || {};
  const pay = await db().get(`payment:${String(b.id || '')}`, { type: 'json' });
  if (!pay) return json(404, { error: 'Payment not found.' });
  if (pay.status !== 'pending') return json(400, { error: 'This payment was already reviewed.' });
  if (b.decision !== 'approve' && b.decision !== 'reject') return json(400, { error: 'Choose approve or reject.' });
  const p = await db().get(`producer:${pay.producerId}`, { type: 'json' });
  if (!p) return json(404, { error: 'Producer not found.' });
  const now = Date.now();
  if (b.decision === 'approve') {
    if (pay.kind === 'activation') {
      p.lifetime = true;
    } else {
      p.credits = (p.credits || 0) + pay.credits;
      p.ledger = [...(p.ledger || []), { at: now, delta: pay.credits, reason: 'topup', ref: pay.id }].slice(-200);
    }
    pay.status = 'approved';
  } else {
    pay.status = 'rejected';
  }
  pay.reviewedAt = now;
  await db().setJSON(`payment:${pay.id}`, pay);
  await db().setJSON(`producer:${p.id}`, p);
  const detail = pay.status === 'approved'
    ? (pay.kind === 'activation' ? 'Your account is activated.' : `${pay.credits} credits were added to your balance.`)
    : 'Contact us if you think this is a mistake.';
  await sendEmail(p.email, `Your ${pay.kind === 'activation' ? 'activation' : 'credit top-up'} was ${pay.status}`,
    `<p>Your M-Pesa code ${esc(pay.mpesaCode)} for ${money(pay.amountKES)} was ${pay.status}.</p>
     <p>${detail}</p>
     <p><a href="${SITE}/dashboard.html">Open your dashboard</a></p>`);
  return json(200, { ok: true, payment: pay });
}

async function adminPayments(event) {
  if (!isAdmin(event)) return json(401, { error: 'Not allowed.' });
  const { blobs } = await db().list({ prefix: 'payment:' });
  const payments = [];
  for (const k of blobs) {
    const pay = await db().get(k.key, { type: 'json' });
    if (!pay || pay.status !== 'pending') continue;
    const p = await db().get(`producer:${pay.producerId}`, { type: 'json' });
    payments.push({
      ...pay,
      producer: p ? (p.stage || p.name) : '', producerEmail: p ? p.email : '',
      producerCredits: p ? (p.credits || 0) : 0, lifetime: p ? p.lifetime === true : false,
    });
  }
  payments.sort((a, b) => a.createdAt - b.createdAt);
  return json(200, { payments });
}

async function adminProducers(event) {
  if (!isAdmin(event)) return json(401, { error: 'Not allowed.' });
  const { blobs } = await db().list({ prefix: 'producer:' });
  const producers = [];
  for (const k of blobs) producers.push(await db().get(k.key, { type: 'json' }));
  return json(200, { producers });
}

async function createInvite(event) {
  if (!isAdmin(event)) return json(401, { error: 'Not allowed.' });
  if (!SITE) return json(503, { error: 'Set SITE_URL in Netlify first, so the invite link can be built.' });
  const b = parseBody(event) || {};
  const email = String(b.email || '').trim();
  if (email && !isEmail(email)) return json(400, { error: 'That email address is not valid.' });
  const token = secret();
  const now = Date.now();
  const invite = {
    token, label: String(b.label || '').trim().slice(0, 80) || 'Invite',
    stage: String(b.stage || '').trim().slice(0, 60), name: String(b.name || '').trim().slice(0, 60),
    email, createdAt: now, expiresAt: now + INVITE_DAYS * DAY, usedAt: null, producerId: null,
  };
  await db().setJSON(`invite:${token}`, invite);
  return json(200, { ok: true, invite: { ...invite, link: inviteLink(token) } });
}

async function listInvites(event) {
  if (!isAdmin(event)) return json(401, { error: 'Not allowed.' });
  const { blobs } = await db().list({ prefix: 'invite:' });
  const invites = [];
  for (const k of blobs) {
    const i = await db().get(k.key, { type: 'json' });
    if (i) invites.push({ ...i, link: inviteLink(i.token) });
  }
  invites.sort((a, b) => b.createdAt - a.createdAt);
  return json(200, { invites });
}

async function licenseAttachment(beat, licenseId) {
  const license = (beat.licenses || []).find(l => l.id === licenseId);
  if (!license || !license.hasPdf) return null;
  const data = await files().get(`license:${beat.id}:${license.id}`, { type: 'arrayBuffer' });
  if (!data) {
    console.error('License PDF missing', beat.id, license.id);
    return null;
  }
  return [{ filename: license.pdfName || 'license.pdf', content: Buffer.from(data).toString('base64') }];
}

async function sendEmail(to, subject, html, attachments) {
  if (!process.env.RESEND_API_KEY || !process.env.EMAIL_FROM) {
    console.log('Email not sent. Set RESEND_API_KEY and EMAIL_FROM.', subject);
    return false;
  }
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: process.env.EMAIL_FROM, to: [to], subject, html, ...(attachments ? { attachments } : {}) }),
  });
  if (!r.ok) console.error('Email failed', r.status);
  return r.ok;
}

async function notifyAdmin(subject, html) {
  if (process.env.ADMIN_EMAIL) await sendEmail(process.env.ADMIN_EMAIL, subject, html);
}

exports.closeDueAuctions = closeDueAuctions;
