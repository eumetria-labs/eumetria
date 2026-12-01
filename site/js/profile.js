// The profile (Profile → Account): the picture and what users say about
// themselves; and under Settings → Devices & API tokens their API tokens
// and the devices they are signed in on. All of it is their own
// (profile.go). Making a token needs a recent proof of who one is, which
// api() asks for when needed (stepup.js).

import { LOCALE, deviceName } from './format.js';
import { h } from './dom.js';
import { state } from './state.js';
import { account, api, reason, refreshUser } from './account.js';
import { confirmNote } from './stepup.js';
import { imageForUpload } from './upload.js';
import { t, tn } from './i18n.js';

const dfDate = new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'short', year: 'numeric' });
const dfTime = new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

// The server scales it to 512 px; this leaves it something to work with.
const PICTURE_SIDE = 1024;

const failed = (body) => body.replaceChildren(h('p', { class: 'empty-tab' }, t('This could not be loaded.')));

// renderAccount draws the picture and "About you" into body.
export async function renderAccount(body) {
  const res = await api('profile').catch(() => null);
  if (!res?.ok) return failed(body);
  const p = await res.json();
  body.replaceChildren(pictureSection(p), aboutSection(p));
}

// renderDevices draws the signed-in devices, the notifications and the API
// tokens into body; newToken is one just made, shown this once.
export async function renderDevices(body, newToken) {
  const [tokens, sessions, push] = await Promise.all(['tokens', 'sessions', 'push'].map((p) => api(p).catch(() => null)));
  if (!tokens?.ok || !sessions?.ok) return failed(body);
  const again = () => renderDevices(body);
  body.replaceChildren(...[
    sessionsSection(await sessions.json(), again),
    push?.ok && pushSection(await push.json(), again),
    tokensSection(body, await tokens.json(), newToken),
  ].filter(Boolean));
}

function section(title, note) {
  const sec = h('section', { class: 'wo-sec' });
  const hd = h('div', { class: 'wo-sec-head' });
  hd.append(h('h3', {}, title));
  if (note) hd.append(h('span', { class: 'muted' }, note));
  sec.append(hd);
  return sec;
}

const message = () => h('p', { class: 'sec-msg', role: 'status', hidden: '' });

function say(msg, text, bad) {
  msg.textContent = text;
  msg.classList.toggle('lock-error', !!bad);
  msg.hidden = false;
}

/* ---------- picture ---------- */

function pictureSection(p) {
  const sec = section(t('Picture'), t('Shown in the menu and next to your notes.'));
  const face = h('div', { class: 'pf-face' });
  const show = (src) => {
    face.replaceChildren(src ? h('img', { src, alt: t('Your picture') }) : h('span', { 'aria-hidden': 'true' }, p.name.slice(0, 1).toUpperCase()));
    remove.hidden = !src;
  };
  const msg = message();
  const picker = h('input', { type: 'file', accept: 'image/*', hidden: '' });
  const pick = h('button', { class: 'pill-btn', type: 'button' }, t('Choose a picture'));
  const remove = h('button', { class: 'pill-btn', type: 'button' }, t('Remove'));
  pick.onclick = () => picker.click();
  const send = async (button, run) => {
    button.disabled = true;
    msg.hidden = true;
    try {
      const res = await run();
      if (res.ok) {
        show((await res.json()).avatar);
        await refreshUser();
        return;
      }
      const why = await reason(res);
      say(msg, res.status === 413 ? t('That image is too large.') : why === 'bad_image' ? t('That image can’t be used.')
        : why === 'busy' ? t('The server is busy with other images. Try again in a moment.') : t('That didn’t work. Try again.'), true);
    } catch (err) {
      say(msg, err instanceof TypeError ? t('Server not reachable.') : t('That image can’t be used.'), true);
    } finally {
      button.disabled = false;
    }
  };
  picker.onchange = () => {
    const file = picker.files[0];
    picker.value = '';
    if (file) send(pick, async () => api('profile/avatar', 'POST', { image: await imageForUpload(file, PICTURE_SIDE) }));
  };
  remove.onclick = () => send(remove, () => api('profile/avatar', 'DELETE'));
  show(p.avatar);
  const row = h('div', { class: 'pf-picture' });
  const actions = h('div', { class: 'sec-row' });
  actions.append(pick, remove, picker);
  row.append(face, actions);
  sec.append(row, msg);
  return sec;
}

/* ---------- about you ---------- */

const PROFILE_ERRORS = {
  bad_person_name: () => t('Names can have up to 64 characters.'),
  bad_email: () => t('That isn’t an e-mail address.'),
  bad_height: () => t('A height from 50 to 272 cm.'),
  bad_box: () => t('Names can have up to 64 characters.'),
  bad_sex: () => t('Pick one of the choices.'),
  bad_birth_date: () => t('That isn’t a date of birth from 1900 to today.'),
};

function aboutSection(p) {
  const sec = section(t('About you'), t('All optional.'));
  const form = h('form', { class: 'set-form pf-form', 'data-save': '' });
  const field = (key, label, attrs = {}, hint) => {
    const row = h('label', { class: 'set-field' });
    const input = h('input', { class: 'field', type: 'text', value: p[key], ...attrs });
    row.append(h('span', { class: 'set-label' }, label), input);
    if (hint) row.append(hint);
    form.append(row);
    return input;
  };
  const first = field('first_name', t('First name'), { autocomplete: 'given-name', maxlength: '64' });
  const surname = field('surname', t('Surname'), { autocomplete: 'family-name', maxlength: '64' });
  // Whether the address is confirmed: only then do alerts go there.
  const state = h('span', { class: 'muted set-hint pf-email-state' });
  const email = field('email', t('E-mail'), { type: 'email', autocomplete: 'email', maxlength: '254' }, state);
  const showState = (q) => {
    const resend = h('button', { class: 'pill-btn small', type: 'button' }, q.email_pending ? t('Send the link again') : t('Send a confirmation link'));
    resend.onclick = async (e) => {
      e.preventDefault();
      resend.disabled = true;
      const res = await api('profile/email/send', 'POST').catch(() => null);
      if (res?.ok) return showState({ ...(await res.json()), sent: true });
      resend.disabled = false;
      if (res && (await reason(res.clone())) === 'reauth') return form.before(confirmNote());
    };
    let text = '';
    if (q.email_pending) text = t('Waiting for {email} to be confirmed: open the link sent there.', { email: q.email_pending });
    else if (!q.email) text = '';
    else if (q.email_verified) text = t('Confirmed: security alerts go to this address.');
    else if (q.mail) text = t('Not confirmed yet: no alerts go there.');
    else text = t('This server sends no e-mail, so the address isn’t confirmed.');
    if (q.sent) text = t('Sent. Open the link in the mail while signed in here.');
    state.replaceChildren(text);
    state.classList.toggle('ok', !!q.email_verified && !q.email_pending && !q.sent);
    if (q.mail && !q.sent && (q.email_pending || (q.email && !q.email_verified))) state.append(' ', resend);
    state.hidden = !text;
  };
  showState(p);
  // Sex and date of birth pick the reference values of vitamins and
  // minerals (Calories → Nutrients); the date also brings a birthday greeting.
  const sexRow = h('label', { class: 'set-field' });
  const sex = h('select', { class: 'field' });
  for (const [v, label] of [['', t('Not given')], ['female', t('Female')], ['male', t('Male')]]) sex.append(h('option', { value: v }, label));
  sex.value = p.sex || '';
  sexRow.append(h('span', { class: 'set-label' }, t('Sex')), sex, h('span', { class: 'muted set-hint' }, t('For the reference values of vitamins and minerals.')));
  form.append(sexRow);
  const birth = field('birth_date', t('Date of birth'), { type: 'date', min: '1900-01-01', max: new Date().toISOString().slice(0, 10) },
    h('span', { class: 'muted set-hint' }, t('Some reference values change with age; and on your birthday the dashboard says so.')));
  const height = field('height_cm', t('Height (cm)'), { type: 'number', inputmode: 'numeric', min: '50', max: '272', step: '1', value: p.height_cm || '' },
    h('span', { class: 'muted set-hint' }, t('So the coach can put your weight in context.')));
  const box = field('box', t('Box or gym'), { autocomplete: 'off', maxlength: '64' },
    h('span', { class: 'muted set-hint' }, t('Shown on the pictures of benchmark workouts.')));
  const msg = message();
  const save = h('button', { class: 'pill-btn pf-save', type: 'submit' }, t('Save'));
  form.append(msg, save);
  form.noValidate = true; // the server's words, in the page's language
  form.onsubmit = async (e) => {
    e.preventDefault();
    save.disabled = true;
    msg.hidden = true;
    try {
      const cm = height.value.trim() === '' ? 0 : Number(height.value);
      if (!Number.isInteger(cm)) return say(msg, PROFILE_ERRORS.bad_height(), true);
      const res = await api('profile', 'PUT', { first_name: first.value, surname: surname.value, email: email.value, height_cm: cm, box: box.value, sex: sex.value, birth_date: birth.value });
      if (res.ok) {
        const q = await res.json();
        box.value = q.box;
        height.value = q.height_cm || '';
        email.value = q.email;
        showState(q);
        form.dispatchEvent(new Event('saved', { bubbles: true }));
        // The greeting and the reference values follow at once.
        await refreshUser();
        document.dispatchEvent(new Event('phases-change'));
        return say(msg, q.email_pending ? t('Saved. A confirmation link went to the new address; until then mail goes to the old one.') : t('Saved.'));
      }
      const why = await reason(res);
      if (why === 'reauth') return form.before(confirmNote());
      say(msg, PROFILE_ERRORS[why]?.() || t('That didn’t work. Try again.'), true);
    } catch {
      say(msg, t('Server not reachable.'), true);
    } finally {
      save.disabled = false;
    }
  };
  sec.append(form);
  return sec;
}

/* ---------- API tokens ---------- */

function tokensSection(body, tokens, newToken) {
  const sec = section(t('API tokens'), t('For scripts and AI apps. A token reads what you may read.'));
  if (newToken) sec.append(tokenShown(newToken));
  const now = Date.now();
  for (const k of tokens) {
    const row = h('div', { class: 'day-item sec-item' });
    const name = h('span', { class: 'name' });
    name.append(h('span', { class: 'txt' }, k.name));
    const old = k.expires && new Date(k.expires) < now;
    const note = [k.scopes.join(', '), old ? t('expired') : k.expires ? t('until {date}', { date: dfDate.format(new Date(k.expires)) }) : t('never expires')];
    if (k.last_used) note.push(t('used {date}', { date: dfDate.format(new Date(k.last_used)) }));
    const revoke = h('button', { class: 'pill-btn', type: 'button' }, t('Revoke'));
    revoke.onclick = async () => {
      if (!confirm(t('Revoke “{name}”? Scripts using it stop working.', { name: k.name }))) return;
      revoke.disabled = true;
      const res = await api('tokens/' + k.id, 'DELETE').catch(() => null);
      if (res?.ok) return renderDevices(body);
      revoke.disabled = false;
    };
    row.append(name, h('span', { class: 'amt' }, note.join(' · ')), revoke);
    sec.append(row);
  }
  sec.append(tokenForm(body));
  return sec;
}

function tokenForm(body) {
  const form = h('form', { class: 'sec-add pf-token' });
  const name = h('input', { class: 'field', type: 'text', maxlength: '64', placeholder: t('Name, e.g. Grafana'), 'aria-label': t('Name of the token'), required: '' });
  const expiry = h('select', { class: 'field', 'aria-label': t('Expires') });
  for (const [days, label] of [[30, t('30 days')], [90, t('90 days')], [365, t('1 year')], [0, t('Never')]]) expiry.append(h('option', { value: days }, label));
  expiry.value = '365';
  const check = (value, label) => {
    const box = h('input', { type: 'checkbox', value });
    const item = h('label', { class: 'share-check' });
    item.append(box, ' ' + label);
    form.append(item);
    return box;
  };
  const add = h('button', { class: 'pill-btn', type: 'submit' }, t('Make token'));
  const msg = message();
  form.append(name, expiry);
  const boxes = [check('read', t('Read the data'))];
  boxes[0].checked = true;
  boxes.push(check('mcp', t('Claude and other AI apps (MCP)')));
  if (account.user?.scopes?.includes('sync')) boxes.push(check('sync', t('Start a sync')));
  form.append(add, msg);
  form.onsubmit = async (e) => {
    e.preventDefault();
    add.disabled = true;
    msg.hidden = true;
    try {
      const res = await api('tokens', 'POST', { name: name.value.trim(), scopes: boxes.filter((b) => b.checked).map((b) => b.value), days: Number(expiry.value) });
      if (res.ok) return await renderDevices(body, (await res.json()).token);
      const why = await reason(res);
      if (why === 'reauth') return form.before(confirmNote());
      say(msg, { bad_scopes: t('Pick at least one thing the token may do.'), bad_name: t('Give the token a name.'), second_factor_required: t('Set up a second factor first: syncing needs one.') }[why] || t('That didn’t work. Try again.'), true);
    } catch {
      say(msg, t('Server not reachable.'), true);
    } finally {
      add.disabled = false;
    }
  };
  return form;
}

// A new token, this once.
function tokenShown(token) {
  const box = h('div', { class: 'sec-codes' });
  box.append(h('p', { class: 'notice' }, t('Your new token. It is shown only now.')), h('code', { class: 'sec-secret pf-secret' }, token));
  const copy = h('button', { class: 'pill-btn', type: 'button' }, t('Copy'));
  copy.onclick = () => navigator.clipboard?.writeText(token).then(() => { copy.textContent = t('Copied'); });
  box.append(copy);
  return box;
}

/* ---------- notifications ---------- */

// pushReady is the service worker, when this browser can get
// notifications at all (iOS only from the home screen).
async function pushReady() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return null;
  return navigator.serviceWorker.getRegistration().catch(() => null);
}

// The key as PushManager wants it: bytes, not base64url.
const keyBytes = (b64) => Uint8Array.from(atob(b64.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

// pushSection turns notifications on this device on or off, lists the
// devices that get them, and sends a test (push.go).
function pushSection(info, again) {
  const sec = section(t('Notifications'), t('Security alerts on your devices, as with e-mail.'));
  const msg = message();
  const here = info.devices.find((d) => d.this);
  const row = h('div', { class: 'sec-row' });
  const toggle = h('button', { class: 'pill-btn', type: 'button', hidden: '' });
  const test = h('button', { class: 'pill-btn', type: 'button' }, t('Send a test'));
  test.hidden = !info.devices.length;
  row.append(toggle, test);
  sec.append(row, msg);
  const fail = (text) => say(msg, text || t('That didn’t work. Try again.'), true);
  (async () => {
    const reg = info.on && info.key ? await pushReady() : null;
    if (!reg) {
      say(msg, info.on ? t('This browser can’t get notifications. On an iPhone, add the page to the home screen first.') : t('Not in the demo.'));
      return;
    }
    const sub = await reg.pushManager.getSubscription().catch(() => null);
    // On here when this session has it and the browser still does.
    const on = !!(here && sub);
    toggle.textContent = on ? t('Turn off on this device') : t('Turn on for this device');
    toggle.hidden = false;
    if (Notification.permission === 'denied' && !on) say(msg, t('Notifications are blocked for this site in the browser’s settings.'));
    toggle.onclick = async () => {
      toggle.disabled = true;
      try {
        if (on) {
          await sub.unsubscribe().catch(() => {});
          if (here) await api('push/' + here.id, 'DELETE');
          return again();
        }
        if ((await Notification.requestPermission()) !== 'granted') return fail(t('Notifications weren’t allowed.'));
        // A subscription made with another key (an old server) can't be used.
        if (sub) await sub.unsubscribe().catch(() => {});
        const fresh = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(info.key) });
        const res = await api('push', 'POST', fresh.toJSON());
        if (res.ok) return again();
        await fresh.unsubscribe().catch(() => {});
        const why = await reason(res);
        fail({ too_many: t('Notifications are on for 10 devices already: turn one off first.'), bad_subscription: t('This browser’s push service isn’t supported.') }[why]
          || t('The server refused it ({reason}).', { reason: why || res.status }));
      } catch (err) {
        // The browser or its push service said no: say what it said.
        console.error('push subscribe', err);
        fail(t('The browser refused it: {reason}', { reason: err?.message || err?.name || String(err) }));
      } finally {
        toggle.disabled = false;
      }
    };
  })();
  test.onclick = async () => {
    test.disabled = true;
    const res = await api('push/test', 'POST').catch(() => null);
    test.disabled = false;
    if (!res?.ok) return fail(res?.status === 429 ? t('Enough notifications for this hour.') : undefined);
    const { sent } = await res.json();
    say(msg, sent ? tn(sent, 'Sent to {n} device.', 'Sent to {n} devices.') : t('No device took it. Turn notifications on again there.'), !sent);
    if (sent < info.devices.length) again();
  };
  for (const d of info.devices) {
    const item = h('div', { class: 'day-item sec-item' });
    const name = h('span', { class: 'name' });
    name.append(h('span', { class: 'txt' }, deviceName(d.user_agent)));
    const off = h('button', { class: 'pill-btn', type: 'button' }, d.this ? t('This device') : t('Turn off'));
    off.disabled = d.this; // the button above, which also tells the browser
    off.onclick = async () => {
      off.disabled = true;
      const res = await api('push/' + d.id, 'DELETE').catch(() => null);
      if (res?.ok) return again();
      off.disabled = false;
    };
    item.append(name, h('span', { class: 'amt' }, t('since {date}', { date: dfDate.format(new Date(d.created_at)) })), off);
    sec.append(item);
  }
  return sec;
}

/* ---------- sessions ---------- */

function sessionsSection(list, again) {
  const sec = section(t('Sessions'), tn(list.length, '{n} signed-in device', '{n} signed-in devices'));
  for (const s of list) {
    const row = h('div', { class: 'day-item sec-item' });
    const name = h('span', { class: 'name' });
    name.append(h('span', { class: 'txt' }, deviceName(s.user_agent)));
    const end = h('button', { class: 'pill-btn', type: 'button' }, s.current ? t('This session') : t('End'));
    end.disabled = s.current;
    end.onclick = async () => {
      end.disabled = true;
      const res = await api('sessions/' + s.id, 'DELETE').catch(() => null);
      if (res?.ok) return again();
      end.disabled = false;
    };
    const note = [t('last seen {date}', { date: dfTime.format(new Date(s.last_seen)) }), s.ip].filter(Boolean);
    row.append(name, h('span', { class: 'amt' }, note.join(' · ')), end);
    sec.append(row);
  }
  return sec;
}

/* ---------- sleep (the site owner's) ---------- */

// The regions whose public holidays the server knows (internal/holidays).
const REGIONS = [
  ['', () => t('None')], ['DE', () => t('Germany (nationwide only)')],
  ...[['BW', 'Baden-Württemberg'], ['BY', 'Bayern'], ['BE', 'Berlin'], ['BB', 'Brandenburg'], ['HB', 'Bremen'], ['HH', 'Hamburg'],
    ['HE', 'Hessen'], ['MV', 'Mecklenburg-Vorpommern'], ['NI', 'Niedersachsen'], ['NW', 'Nordrhein-Westfalen'], ['RP', 'Rheinland-Pfalz'],
    ['SL', 'Saarland'], ['SN', 'Sachsen'], ['ST', 'Sachsen-Anhalt'], ['SH', 'Schleswig-Holstein'], ['TH', 'Thüringen']]
    .map(([c, name]) => ['DE-' + c, () => name]),
  ['AT', () => t('Austria')],
];
// Monday first, as the week is shown; the numbers are Sunday 0.
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0];
const weekdayName = (d) => new Intl.DateTimeFormat(LOCALE, { weekday: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, 10, 15 + d)));

// renderSleep draws the owner's sleep settings into body: the goal of the
// Sleep score, the days off and the public holidays of the chronotype.
export async function renderSleep(body) {
  const res = await api('profile').catch(() => null);
  if (!res?.ok) return failed(body);
  const sl = (await res.json()).sleep || {};
  const sec = section(t('Sleep'), t('Yours: the sleep this site shows is your Fitbit’s.'));
  const form = h('form', { class: 'set-form pf-form pf-sleep', 'data-save': '' });

  // The goal in hours and minutes, from 4 to 12 hours.
  const goal = sl.goal || state?.data?.sleep_goal || 480;
  const hours = h('select', { class: 'field', 'aria-label': t('Hours') });
  for (let v = 4; v <= 12; v++) hours.append(h('option', { value: v }, `${v} h`));
  const mins = h('select', { class: 'field', 'aria-label': t('Minutes') });
  for (let v = 0; v < 60; v += 5) mins.append(h('option', { value: v }, `${String(v).padStart(2, '0')} min`));
  hours.value = String(Math.floor(goal / 60));
  mins.value = String(Math.round((goal % 60) / 5) * 5);
  const keep = () => { if (hours.value === '12') mins.value = '0'; mins.disabled = hours.value === '12'; };
  hours.onchange = keep;
  keep();
  const goalRow = h('div', { class: 'set-field' });
  const pair = h('div', { class: 'pf-pair' });
  pair.append(hours, mins);
  goalRow.append(h('span', { class: 'set-label' }, t('Sleep goal')), pair, h('span', { class: 'muted set-hint' }, t('How long you want to sleep: the Sleep score measures against it.')));
  form.append(goalRow);

  // The weekdays off: the nights before them are free nights.
  const off = new Set(sl.free_days ?? [0, 6]);
  const days = h('div', { class: 'pf-days', role: 'group', 'aria-label': t('Days off') });
  for (const d of WEEKDAYS) {
    const b = h('button', { type: 'button', class: 'ci-tag', 'aria-pressed': String(off.has(d)) }, weekdayName(d));
    b.onclick = () => { off.has(d) ? off.delete(d) : off.add(d); b.setAttribute('aria-pressed', String(off.has(d))); };
    days.append(b);
  }
  const daysRow = h('div', { class: 'set-field pf-wide' });
  daysRow.append(h('span', { class: 'set-label' }, t('Days off')), days,
    h('span', { class: 'muted set-hint' }, t('Your usual days without work. The nights before them are free nights, for your chronotype and social jetlag. Shifts that change don’t fit a week; leave the usual ones.')));
  form.append(daysRow);

  const region = h('select', { class: 'field' });
  for (const [code, name] of REGIONS) region.append(h('option', { value: code }, name()));
  region.value = sl.holidays || '';
  const regionRow = h('label', { class: 'set-field' });
  regionRow.append(h('span', { class: 'set-label' }, t('Public holidays')), region,
    h('span', { class: 'muted set-hint' }, t('Their nights count as free too. Only holidays of the whole state.')));
  form.append(regionRow);
  form.append(h('p', { class: 'muted set-hint pf-wide' }, t('Vacation: add it under Phases & Events. A single day off: tag it “Day off” in the check-in.')));

  const msg = message();
  const save = h('button', { class: 'pill-btn pf-save', type: 'submit' }, t('Save'));
  form.append(msg, save);
  form.onsubmit = async (e) => {
    e.preventDefault();
    save.disabled = true;
    msg.hidden = true;
    try {
      const body = { goal: Number(hours.value) * 60 + Number(mins.value), free_days: [...off].sort(), holidays: region.value };
      const r = await api('profile/sleep', 'PUT', body);
      if (!r.ok) return say(msg, t('That didn’t work. Try again.'), true);
      form.dispatchEvent(new Event('saved', { bubbles: true }));
      // The scores and the chronotype are worked out again.
      document.dispatchEvent(new CustomEvent('checkins-change', { detail: { scores: true } }));
      say(msg, t('Saved.'));
    } catch {
      say(msg, t('Server not reachable.'), true);
    } finally {
      save.disabled = false;
    }
  };
  sec.append(form);
  body.replaceChildren(sec);
}
