/* GitHub Actions 예약(cron)은 3~6시간씩 밀린다(2026-12 실측: 06:15 KST 예약 → 09:30~11:40 실행).
 * 상시 켜져 있는 Mac mini 의 launchd 가 정해진 시각에 workflow_dispatch 로 직접 깨운다.
 * 워크플로의 cron 은 그대로 둔다 — 맥이 꺼져 있어도 늦게나마 도는 예비 경로이고, 두 번 돌아도 결과는 같다.
 *
 * 사용: node scripts/dispatch_workflows.mjs fedwatch.yml ice-cds.yml@15 finra-credit.yml@30
 *       (@N = 시작 후 N분 뒤에 실행)  /  토큰: 볼트의 GITHUB_TOKEN */
import { loadVault, kstNow } from "./_mac_env.mjs";

const REPO = "minguisstockgoat/overnight-terminal";
const token = process.env.GITHUB_TOKEN || loadVault().GITHUB_TOKEN;
if (!token) { console.error("[dispatch] GITHUB_TOKEN 없음"); process.exit(2); }

const jobs = process.argv.slice(2).map(a => { const [wf, d] = a.split("@"); return { wf, delayMin: Number(d || 0) }; })
  .sort((a, b) => a.delayMin - b.delayMin);
if (!jobs.length) { console.error("usage: dispatch_workflows.mjs <workflow.yml>[@분] ..."); process.exit(2); }

const t0 = Date.now();
let failed = 0;
for (const j of jobs) {
  const wait = t0 + j.delayMin * 60_000 - Date.now();
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  let ok = false, last = "";
  for (let attempt = 1; attempt <= 3 && !ok; attempt++) {
    try {
      const res = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${j.wf}/dispatches`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "User-Agent": "overnight-terminal-dispatch", "X-GitHub-Api-Version": "2022-11-28" },
        body: JSON.stringify({ ref: "main" }),
        signal: AbortSignal.timeout(20_000),
      });
      ok = res.status === 204;
      if (!ok) last = `HTTP ${res.status} ${(await res.text()).slice(0, 160)}`;
    } catch (e) { last = e.message; }
    if (!ok && attempt < 3) await new Promise(r => setTimeout(r, 30_000));
  }
  console.log(`[dispatch] ${kstNow()} ${j.wf} ${ok ? "OK" : "실패 — " + last}`);
  if (!ok) failed++;
}
process.exit(failed ? 1 : 0);
