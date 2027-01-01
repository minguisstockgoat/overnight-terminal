/* 오버나잇 터미널 수집 상태 점검 — Mac mini launchd 가 하루 두 번 돌린다(07:10 매일, 18:40 평일).
 * 문제가 있을 때만 텔레그램(볼트 TELEGRAM_BOT_TOKEN → TELEGRAM_CHAT_ID, 개인 대화)으로 알린다.
 * "워크플로는 성공인데 값은 비어 있는" 조용한 고장을 잡는 게 목적이다
 * (실례: fomc.json 일정 소진으로 FedWatch 2주 공백, 페이지 개편으로 선도곡선 3개월 정지).
 *
 * 사용: node scripts/healthcheck.mjs            문제 있으면 알림
 *       node scripts/healthcheck.mjs --dry      알림 없이 결과만 출력
 *       node scripts/healthcheck.mjs --ping     알림 경로 확인용 메시지 1건 전송 */
import { execFileSync } from "node:child_process";
import { loadVault, kstNow } from "./_mac_env.mjs";

const SITE = "https://minguisstockgoat.github.io/overnight-terminal/";
const PROXY = "https://hynix-proxy.eogks879.workers.dev/?url=";
const K200 = "https://k200-night.eogks879.workers.dev/";
const HOUR = 3600_000, DAY = 24 * HOUR;
const args = new Set(process.argv.slice(2));
const problems = [], notes = [];

const getJson = async (url, ms = 20_000) => {
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 overnight-terminal-healthcheck" }, signal: AbortSignal.timeout(ms) });
  if (!res.ok) throw new Error("HTTP " + res.status);
  return res.json();
};
const site = f => getJson(SITE + f + "?t=" + Date.now());
const check = async (name, fn) => { try { await fn(); } catch (e) { problems.push(`${name}: 확인 실패 (${e.message})`); } };

/* KST 달력 계산은 UTC+9 로 민 Date 의 getUTC* 로 한다 */
const kst = (t = Date.now()) => new Date(t + 9 * HOUR);
/* 가장 최근의 "예약 실행 시각"(KST hh:mm, 허용 요일) — 실행·커밋 여유로 grace 분 이전 것만 센다 */
function lastScheduled(hh, mm, days, graceMin = 25) {
  const lim = Date.now() - graceMin * 60_000;
  const k = kst(lim);
  for (let back = 0; back < 8; back++) {
    const t = Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate() - back, hh, mm) - 9 * HOUR;
    if (t <= lim && days.includes(kst(t).getUTCDay())) return t;
  }
  return null;
}
const TUE_SAT = [2, 3, 4, 5, 6], EVERY = [0, 1, 2, 3, 4, 5, 6];
const fmtK = t => new Date(t).toLocaleString("sv-SE", { timeZone: "Asia/Seoul" }).slice(5, 16);
const nyDate = t => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(t));

/* ── 1. FedWatch ── */
await check("FedWatch", async () => {
  const [cfg, hist] = [await site("fomc.json"), await site("data/fedwatch_history.json")];
  const last = hist.days[hist.days.length - 1];
  const exp = lastScheduled(6, 15, TUE_SAT);
  if (exp && last.date < nyDate(exp)) problems.push(`FedWatch: 마지막 기록 ${last.date} — ${fmtK(exp)} 예약분이 안 들어옴`);
  if (!last.meetings || !last.meetings.length) problems.push(`FedWatch: ${last.date} 기록에 회의별 값이 비어 있음 (fomc.json 일정 확인)`);
  const today = nyDate(Date.now());
  const future = cfg.meetings.filter(m => m.end >= today);
  if (future.length <= 1) problems.push(`FedWatch: fomc.json 에 남은 FOMC 회의 ${future.length}개 — 다음 해 일정 추가 필요`);
  if (cfg.targetMidPct != null && last.base != null && Math.abs(last.base - cfg.targetMidPct) > 0.15)
    problems.push(`FedWatch: 내재 금리 ${last.base}% vs fomc.json 목표 중간값 ${cfg.targetMidPct}% — 목표금리 갱신 필요`);
});

/* ── 2. ICE CDS / FINRA ── */
for (const [name, file, hh, mm] of [["ICE CDS", "data/ice_cds.json", 6, 30], ["FINRA 크레딧", "data/finra_credit.json", 6, 45]]) {
  await check(name, async () => {
    const j = await site(file);
    const exp = lastScheduled(hh, mm, TUE_SAT);
    const upd = Date.parse(j.updatedAt);
    if (exp && !(upd >= exp)) problems.push(`${name}: 마지막 갱신 ${fmtK(upd)} — ${fmtK(exp)} 예약분이 안 들어옴`);
    if (j.missing && j.missing.length) problems.push(`${name}: 누락 종목 ${j.missing.join(", ")}`);
    if (j.items && !j.items.length) problems.push(`${name}: 종목이 0개`);
    if (j.segments && !j.segments.length) problems.push(`${name}: 세그먼트가 0개`);
  });
}

/* ── 3. Silicon Data ── */
await check("Silicon Data", async () => {
  const j = await site("data/silicondata.json");
  const exp = lastScheduled(9, 20, EVERY);
  const upd = Date.parse(j.updated);
  if (exp && !(upd >= exp)) problems.push(`Silicon Data: 마지막 갱신 ${fmtK(upd)} — ${fmtK(exp)} 예약분이 안 들어옴`);
  if (j.errors && j.errors.length) problems.push(`Silicon Data: 수집 오류 ${j.errors.join(" | ").slice(0, 200)}`);
  const ageDays = d => (Date.now() - Date.parse(d + "T00:00:00Z")) / DAY;
  const old = Object.entries(j.series || {}).filter(([, s]) => !s.latestDate || ageDays(s.latestDate) > 5).map(([k]) => k);
  if (old.length) problems.push(`Silicon Data: 5일 넘게 멈춘 지수 ${old.join(", ")}`);
  if (!j.forward || ageDays(j.forward.date) > 7) problems.push(`Silicon Data: 선도곡선이 ${j.forward ? j.forward.date : "없음"} 에서 멈춤`);
});

/* ── 4. Yahoo 시세 프록시(대시보드의 실시간 시세 전부가 이 워커 하나에 의존) ── */
let krxOpenToday = null;   // 오늘 KOSPI 가 열렸는가 → K200 야간장 휴장 판단에 쓴다
await check("시세 프록시", async () => {
  const u = "https://query1.finance.yahoo.com/v8/finance/spark?symbols=" + encodeURIComponent("ES=F,KRW=X,^TNX,CL=F,BTC-USD") + "&range=2d&interval=5m";
  const j = await getJson(PROXY + encodeURIComponent(u));
  const map = j.spark ? Object.fromEntries(j.spark.result.map(r => [r.symbol, r.response[0]])) : j;
  /* 휴장·거래일 전환 때 Yahoo가 선물 봉만 비워 보내기도 한다. 대시보드는 그때 마지막 체결가로
     타일을 채우므로(app.js applySeries) 체결가까지 없을 때만 고장으로 본다. */
  const noBars = ["ES=F", "KRW=X", "^TNX", "CL=F", "BTC-USD"].filter(s => !(map[s] && (map[s].timestamp || []).length));
  const empty = noBars.filter(s => (map[s]?.fulldayPrice ?? map[s]?.meta?.regularMarketPrice) == null);
  const quoteOnly = noBars.filter(s => !empty.includes(s));
  if (quoteOnly.length) notes.push(`시세 프록시: 봉 없이 마지막 체결가만 오는 심볼 ${quoteOnly.join(", ")}`);
  if (empty.length) problems.push(`시세 프록시: 응답은 오는데 값이 빈 심볼 ${empty.join(", ")}`);
  const btc = map["BTC-USD"], ts = btc && btc.timestamp;
  if (ts && ts.length && Date.now() / 1000 - ts[ts.length - 1] > 3600) problems.push("시세 프록시: BTC 시세가 1시간 넘게 멈춤 (Yahoo 지연 또는 캐시 고착)");
  const c = await getJson(PROXY + encodeURIComponent("https://query1.finance.yahoo.com/v8/finance/chart/%5EKS11?range=1d&interval=5m"));
  const t = c.chart.result[0].meta.regularMarketTime * 1000;
  krxOpenToday = kst(t).toISOString().slice(0, 10) === kst().toISOString().slice(0, 10);
});

/* ── 5. K200 야간선물 릴레이 (야간장 시간에만) ── */
{
  const k = kst(), dow = k.getUTCDay(), mins = k.getUTCHours() * 60 + k.getUTCMinutes();
  const evening = dow >= 1 && dow <= 5 && mins >= 18 * 60 + 15;   // 월~금 18:15~
  const dawn = dow >= 2 && dow <= 6 && mins < 5 * 60 + 55;         // 화~토 ~05:55
  if (evening || dawn) {
    let pid = null;
    try { pid = (execFileSync("launchctl", ["list", "com.minguis.k200night"], { encoding: "utf8" }).match(/"PID" = (\d+)/) || [])[1]; }
    catch { problems.push("K200 야간선물: launchd 작업 com.minguis.k200night 이 등록돼 있지 않음"); }
    await check("K200 야간선물", async () => {
      const j = await getJson(K200);
      const age = j.ageSec ?? (Date.now() - Date.parse(j.receivedAt)) / 1000;
      const holiday = evening && krxOpenToday === false;   // 주간장이 안 열린 날은 야간장도 없다
      if (holiday) { notes.push("K200: 오늘 주간장 휴장 — 야간장 점검 생략"); return; }
      if (!pid) problems.push("K200 야간선물: 야간장 시간인데 릴레이 프로세스가 떠 있지 않음");
      if (age > 1800) problems.push(`K200 야간선물: Worker 에 ${Math.round(age / 60)}분째 새 시세 없음` + (pid ? " (릴레이는 떠 있음 — KIS 웹소켓 멈춤 의심)" : ""));
    });
  }
}

/* ── 결과 ── */
async function telegram(text) {
  const v = loadVault();
  if (!v.TELEGRAM_BOT_TOKEN || !v.TELEGRAM_CHAT_ID) { console.error("[health] 텔레그램 키 없음"); return false; }
  const res = await fetch(`https://api.telegram.org/bot${v.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: v.TELEGRAM_CHAT_ID, text, disable_web_page_preview: true }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) console.error("[health] 텔레그램 전송 실패 HTTP " + res.status);
  return res.ok;
}

console.log(`[health] ${kstNow()} 문제 ${problems.length}건` + (notes.length ? ` · ${notes.join(" · ")}` : ""));
for (const p of problems) console.log("  - " + p);

if (args.has("--ping")) {
  await telegram(`오버나잇 터미널 점검 알림이 연결됐습니다.\n지금 상태: ${problems.length ? "문제 " + problems.length + "건\n" + problems.map(p => "• " + p).join("\n") : "이상 없음"}\n\n앞으로는 문제가 있을 때만 이 대화로 알립니다(매일 07:10, 평일 18:40 점검).`);
} else if (problems.length && !args.has("--dry")) {
  await telegram(`⚠️ 오버나잇 터미널 수집 이상 ${problems.length}건\n` + problems.map(p => "• " + p).join("\n") + `\n\n${SITE}`);
}
process.exit(problems.length ? 1 : 0);
