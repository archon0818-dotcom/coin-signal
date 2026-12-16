// 매일 오전 9시(한국) 일봉 마감 뒤: 추세 신호가 바뀌었으면 텔레그램으로 알림.
// 계산은 앱(index.html)에 들어 있는 엔진을 그대로 씀.
const fs = require('fs'), path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const Engine = new Function(html.match(/<script id="engine">([\s\S]*?)<\/script>/)[1] + '\nreturn Engine;')();

const DAY = 864e5, SYMS = ['BTCUSDT', 'ETHUSDT'];
const env = process.env;
const fmt = p => p.toLocaleString('en-US', { maximumFractionDigits: p >= 1000 ? 0 : 1 });
const sign = v => (v >= 0 ? '+' : '') + (v * 100).toFixed(1) + '%';
const kst = t => new Date(t).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric' });

async function daily(sym) { // 바이낸스 현물 일봉. 마지막은 아직 안 끝난 봉(지금 가격용)
  let out = [], start = Date.now() - 3600 * DAY;
  for (;;) {
    const r = await fetch(`https://data-api.binance.vision/api/v3/klines?symbol=${sym}&interval=1d&startTime=${Math.floor(start)}&limit=1000`);
    if (!r.ok) throw new Error(`${sym} 시세 HTTP ${r.status}`);
    const b = await r.json();
    out = out.concat(b.map(k => ({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], ct: k[6] })));
    if (b.length < 1000) break;
    start = b[b.length - 1][0] + 1;
  }
  return out;
}

function read(sym, all, now = Date.now()) {
  const c = all.filter(k => k.ct < now);
  const last = c[c.length - 1];
  if (c.length < 500 || now - last.ct > DAY + 36e5) throw new Error(sym + ' 시세가 오래됐거나 모자람');
  const g = Engine.trendSignal(c);
  // 살 양: 코인당 총액의 절반, 많이 출렁일 땐 더 적게 (앱과 같은 계산)
  return { sym, name: sym.replace('USDT', ''), c, g, price: all[all.length - 1].c, flipped: g.since === last.t, share: Engine.volWeight(c) / SYMS.length };
}

// 바뀐 날 알림
function flipText({ name, g, price, share }) {
  if (g.on) return [
    `🟢 ${name} 사기 신호`,
    `진입가: 지금 ${fmt(price)} 근처`,
    `살 금액: 총액의 ${Math.round(share * 100)}% (100만원이면 ${Math.round(share * 100)}만원)`,
    `손절가: ${fmt(g.flip)} (내일 오전 9시 가격이 이 아래면 팔기 · 지금보다 ${sign(g.flip / price - 1)}) · 매일 조금씩 바뀜, 팔 때 되면 알림 감`,
    `익절가: 없음. 팔기 알림 올 때 팔기 (검증: 미리 익절하면 훨씬 덜 벎)`,
    `참고: 과거엔 10번 중 8번이 작은 손실, 가끔 크게 이익`
  ].join('\n');
  const t = g.trades[g.trades.length - 1];
  return [
    `⚪ ${name} 팔기 신호`,
    `가진 ${name} 전부, 지금 ${fmt(price)} 근처에서 팔기`,
    t ? `지난 매수 ${kst(t.inT + DAY)} ${fmt(t.inP)} → 수익 ${sign(t.ret)} (수수료 포함, 9시 가격 기준)` : '',
    `다음 사기 기준: 내일 오전 9시 가격이 ${fmt(g.flip)} 위`
  ].filter(Boolean).join('\n');
}
// 상태 요약 (월요일 생존 확인 · 테스트)
const statusLine = ({ name, g, price }) => g.on
  ? `${name} 🟢 보유 · 지금 ${fmt(price)} · 손절(팔기) 기준 ${fmt(g.flip)} 아래`
  : `${name} ⚪ 현금 · 지금 ${fmt(price)} · 사기 기준 ${fmt(g.flip)} 위`;

// 가상 장부: 12/17부터 알림대로만 했다면 100만원이 지금 얼마인지 (진짜 돈 아님, 앱과 같은 계산)
function ledgerLine(list) {
  if (list.length !== SYMS.length) return '';
  const L = Engine.LEDGER, r = Engine.port(Object.fromEntries(list.map(x => [x.sym, x.c])), { from: L.start, volT: L.volT, initial: false });
  const value = list.reduce((a, x) => a + (r.hold[x.sym] ? r.hold[x.sym].qty * x.price : 0), r.cash);
  return `📒 가상 장부 ${(value * 100).toFixed(1)}만원 (시작 100만원, 끝난 매매 ${r.trades.length}번)`;
}

function messages(list, event, now = Date.now()) {
  const out = list.filter(x => x.flipped).map(flipText);
  const monday = new Date(now + 9 * 36e5).getUTCDay() === 1;
  if (!out.length && (event !== 'schedule' || monday))
    out.push([event === 'schedule' ? '✅ 봇 정상 작동 중 (월요일 확인)' : '🔧 테스트 알림', ...list.map(statusLine), ledgerLine(list), '신호가 바뀌면 그날 알려줄게'].filter(Boolean).join('\n'));
  return out;
}

async function sentToday() { // 예약 실행을 하루 2번 걸어 둠: 첫 번째가 성공했으면 두 번째는 건너뜀
  const day = new Date().toISOString().slice(0, 10);
  const r = await fetch(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}/actions/workflows/signal.yml/runs?event=schedule&status=success&created=%3E%3D${day}&per_page=1`,
    { headers: { authorization: 'Bearer ' + env.GH_TOKEN, accept: 'application/vnd.github+json' } });
  return r.ok && (await r.json()).total_count > 0;
}

async function send(text) {
  const r = await fetch(`https://api.telegram.org/bot${env.TG_TOKEN}/sendMessage`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: env.TG_CHAT, text })
  });
  if (!r.ok) throw new Error('텔레그램 전송 실패 HTTP ' + r.status + ' (토큰·chat id 확인)');
}

async function main() {
  if (env.EVENT === 'schedule' && env.GH_TOKEN && await sentToday()) return console.log('오늘은 이미 확인함');
  const list = [];
  for (const sym of SYMS) list.push(read(sym, await daily(sym)));
  for (const x of list) console.log(`::notice title=${x.name}::${statusLine(x)} · 오늘 바뀜 ${x.flipped ? '예' : '아니오'} · ${kst(x.g.since + DAY)}부터`);
  const note = ledgerLine(list);
  if (note) console.log('::notice title=ledger::' + note);
  const msgs = messages(list, env.EVENT);
  if (!env.TG_TOKEN || !env.TG_CHAT) return console.log('::warning title=telegram::텔레그램 설정(TG_TOKEN, TG_CHAT)이 없어서 안 보냄');
  for (const m of msgs) await send(m);
  console.log(`::notice title=telegram::${msgs.length}건 보냄`);
}

module.exports = { read, messages };
if (require.main === module) main().catch(e => { console.log('::error title=bot::' + e.message); process.exit(1); });
